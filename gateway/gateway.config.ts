// Where Hive Gateway sends each subgraph, where it isn't where supergraph.graphql says, which names
// the forwarded ports supergraph.sh read the schemas through. The gateway's image has this file, and
// app.bicep gives each address.
const locations = { views: process.env.VIEWS_URL, trades_mutations: process.env.TRADES_MUTATIONS_URL }

export const gatewayConfig = {
  transportEntries: Object.fromEntries(
    Object.entries(locations)
      .filter(([, location]) => location)
      .map(([subgraph, location]) => [subgraph, { location }]),
  ),
}
