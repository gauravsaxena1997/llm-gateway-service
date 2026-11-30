import type { InferRequestBody } from '../types.js'

const clientIds = ['GAURAV_PORTFOLIO', 'VIVAHVERSE', 'DINEHALO'] as const
type OpenAIClientId = (typeof clientIds)[number]
type OpenAIFeature = 'portfolio-chat' | 'vivahverse-hashtag-generator' | 'menu-import'

export const openAIModel = 'gpt-6-luna'

export interface OpenAIRoute {
  projectId: string
  apiKey: string
  model: typeof openAIModel
  feature: OpenAIFeature
  stage?: 'name-analysis' | 'generation'
}

type Project = Pick<OpenAIRoute, 'projectId' | 'apiKey'>

export function loadOpenAIProjects(clients: Record<string, unknown>): ReadonlyMap<string, Project> {
  const projects = new Map<string, Project>()
  const projectIds = new Set<string>()
  const keys = new Set<string>()
  for (const clientId of (process.env.OPENAI_ENABLED_CLIENT_IDS ?? '').split(',').map((id) => id.trim()).filter(Boolean)) {
    if (!clientIds.includes(clientId as OpenAIClientId) || !Object.hasOwn(clients, clientId)) {
      throw new Error('OPENAI_ENABLED_CLIENT_IDS must contain only supported, configured gateway clients')
    }
    const projectId = process.env[`OPENAI_PROJECT_ID_${clientId}`]?.trim()
    const apiKey = process.env[`OPENAI_API_KEY_${clientId}`]?.trim()
    if (!projectId || !/^proj_[A-Za-z0-9]+$/.test(projectId) || !apiKey || !/^sk-(proj|svcacct)-[A-Za-z0-9_-]+$/.test(apiKey)) {
      throw new Error(`Set the OpenAI project ID and project-scoped key for ${clientId}`)
    }
    if (projectIds.has(projectId) || keys.has(apiKey)) {
      throw new Error('Each enabled OpenAI client must have its own project and key')
    }
    projects.set(clientId, { projectId, apiKey })
    projectIds.add(projectId)
    keys.add(apiKey)
  }
  return projects
}

export function selectOpenAIRoute(
  projects: ReadonlyMap<string, Project>,
  clientId: string,
  body: InferRequestBody,
): OpenAIRoute | undefined {
  const project = projects.get(clientId)
  if (!project || body.stream || body.tools?.length || body.messages.some((message) => message.role === 'tool')) {
    return undefined
  }
  const route = { ...project, model: openAIModel } as const
  const explicit = body.provider === 'openai'
  if (clientId === 'GAURAV_PORTFOLIO' && (!body.provider || explicit)) {
    return { ...route, feature: 'portfolio-chat' }
  }
  if (body.provider !== 'ollama' && !explicit) return undefined
  if (clientId === 'DINEHALO' && body.appId === 'passthemenu') {
    return { ...route, feature: 'menu-import' }
  }
  const stage = body.metadata?.stage
  if (
    clientId === 'VIVAHVERSE' &&
    body.metadata?.feature === 'vivahverse-hashtag-generator' &&
    (stage === 'name-analysis' || stage === 'generation')
  ) {
    return { ...route, feature: 'vivahverse-hashtag-generator', stage }
  }
}
