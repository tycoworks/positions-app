// What goes into the one GraphQL schema: tycostream's queries and subscriptions over Materialize's
// views, for every read, and each table's mutations, for every write, from the OpenAPI documents
// Restate serves for them. The schema step reads this file and writes gateway/supergraph.graphql. It
// names no table: it takes every Restate service whose name ends in MUTATIONS.
import { createRenameTransform, defineConfig, loadGraphQLHTTPSubgraph } from '@graphql-mesh/compose-cli'
import { loadOpenAPISubgraph } from '@omnigraph/openapi'

const MUTATIONS = '_mutations' // the end of the name of each table's service of mutations, as in trades_mutations
const RESTATE_WAIT_SECONDS = 60

// A service's address, from the variable the environment sets, without its trailing slash
function address(variable: string): string {
  const url = process.env[variable]
  if (!url) throw new Error(`${variable} is not set`)
  return url.replace(/\/$/, '')
}

const restateAdmin = address('RESTATE_ADMIN_URL')
const restateIngress = address('RESTATE_INGRESS_URL')

// The names of the services of mutations Restate has. It has them once Restate's operator has
// registered the handlers, so this waits for them.
async function mutationServices(): Promise<string[]> {
  for (let waited = 0; waited <= RESTATE_WAIT_SECONDS; waited++) {
    const response = await fetch(`${restateAdmin}/services`).catch(() => undefined)
    const names: string[] = response?.ok ? (await response.json()).services.map((service: { name: string }) => service.name) : []
    const mutations = names.filter((name) => name.endsWith(MUTATIONS))
    if (mutations.length) return mutations
    await new Promise((resolve) => setTimeout(resolve, 1000))
  }
  throw new Error(`Restate has no service ending in ${MUTATIONS} after ${RESTATE_WAIT_SECONDS} seconds`)
}

// Restate's OpenAPI document for a service, cut down to the calls that wait for a handler's answer. The
// full document also describes sending a call without waiting and looking a call up.
async function restateDocument(service: string): Promise<object> {
  const response = await fetch(`${restateAdmin}/services/${service}/openapi`)
  if (!response.ok) throw new Error(`Restate has no OpenAPI document for ${service}: ${response.status} ${await response.text()}`)
  const document = await response.json()
  const calls = Object.keys(document.paths).filter((path) => path.startsWith(`/restate/call/${service}/`))
  document.paths = Object.fromEntries(calls.map((path) => [path, document.paths[path]]))
  // Restate's idempotency-key header is left out of the arguments. A mutation makes its own key.
  for (const path of calls) delete document.paths[path].post.parameters
  return document
}

// Mesh adds _Input to the name of each type a mutation takes. Each type keeps the title its handler
// gives it, as Hasura names it.
const hasuraNames = createRenameTransform({ renames: [{ from: { type: '^(\\w+)_Input$' }, to: { type: '$1' }, useRegExpForTypes: true }] })

const mutations = await Promise.all(
  (await mutationServices()).map(async (service) => ({
    sourceHandler: loadOpenAPISubgraph(service, { source: await restateDocument(service), endpoint: restateIngress, ignoreErrorResponses: true }),
    transforms: [hasuraNames],
  })),
)

export const composeConfig = defineConfig({
  subgraphs: [{ sourceHandler: loadGraphQLHTTPSubgraph('views', { endpoint: address('TYCOSTREAM_URL') }) }, ...mutations],
})
