// Each subgraph's address from the environment, in place of the supergraph's
const locations = { views: process.env.VIEWS_URL, trades_mutations: process.env.TRADES_MUTATIONS_URL }

export const gatewayConfig = {
  transportEntries: Object.fromEntries(
    Object.entries(locations)
      .filter(([, location]) => location)
      .map(([subgraph, location]) => [subgraph, { location }]),
  ),
}
