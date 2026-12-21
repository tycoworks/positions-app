import { createGrid, ModuleRegistry, AllCommunityModule, themeAlpine } from 'ag-grid-community';
import { TradeStatus } from '../backend/enums.ts';
import { BACKEND, Backend, Operation, gql, subscribe } from './graphql.js';
import { requestTrade, answerRequest } from './requests.js';

ModuleRegistry.registerModules([AllCommunityModule]);

// The sources the app subscribes to, and each one's key
const POSITIONS = 'positions';
const TRADES = 'trades';
const REQUESTS = 'requests';
const POSITION_KEY = 'instrument_id';
const TRADE_KEY = 'id';

const LIMITS = 'limits';

// The buttons a pending trade has, and the status each one sets
const ANSWERS = [
  { label: 'Approve', status: TradeStatus.Booked },
  { label: 'Reject', status: TradeStatus.Rejected },
];

// The colour of each status a request can show
const STATUS_COLORS = {
  [TradeStatus.Pending]: '#b26a00',
  [TradeStatus.Rejected]: 'red',
  [TradeStatus.Expired]: 'gray',
};

// Setup positions grid, with each position's limits beside it
const positionsColumnConfig = getPositionsColumnConfig();
const positionsFields = Object.keys(positionsColumnConfig);
const limitsColumnConfig = getLimitsColumnConfig();
const limitsFields = Object.keys(limitsColumnConfig);
const positionsGridApi = createPositionsGrid();

// Setup trades grid, which holds every position's booked trades and shows the selected position's
const tradesColumnConfig = getTradesColumnConfig();
const tradesFields = Object.keys(tradesColumnConfig);
const tradesGridApi = createTradesGrid();

// Setup requests grid, which holds every position's requests and shows the selected position's
const requestsGridApi = createRequestsGrid();

// The selected position's key, which the trades and requests grids filter by
let selectedPosition = null;

// The ticket's controls
const symbolSelect = document.querySelector('#ticket-symbol');
const quantityInput = document.querySelector('#ticket-quantity');
const priceInput = document.querySelector('#ticket-price');
const buyButton = document.querySelector('#ticket-buy');
const sellButton = document.querySelector('#ticket-sell');
const ticketStatus = document.querySelector('#ticket-status');

// One id for each ticket, not each click. It changes only once a request is sent, so pressing a
// button again after a failure sends the same request again, and books it once.
let ticketId = crypto.randomUUID();

buyButton.addEventListener('click', () => sendRequest(1));
sellButton.addEventListener('click', () => sendRequest(-1));
symbolSelect.addEventListener('change', fillPrice);

// One subscription for the whole page, in each backend's form
const POSITIONS_SUBSCRIPTIONS = {
  // tycostream's. Each message is one timestamp's updates, the first the snapshot. Each update carries
  // an operation, the row's key, and the row's data: the whole row for an INSERT and for an UPDATE of a
  // row that changed, and null for a DELETE and for an UPDATE where only a list changed. A list's
  // updates come beside the data, in their parent's update.
  [Backend.Tycoworks]: gql`
    subscription Positions($booked: trade_status!, $requested: trade_status!) {
      positions {
        operation
        key
        data {
          instrument_id symbol latest_price net_position market_value avg_cost_basis theoretical_pnl
          limits { position_limit utilisation pending_buys pending_sells available_to_buy available_to_sell }
        }
        trades(where: { status: { _eq: $booked } }) {
          operation
          key
          data { id instrument_id executed_at quantity price }
        }
        requests(where: { status: { _neq: $requested } }) {
          operation
          key
          data { id instrument_id executed_at quantity price status }
        }
      }
    }
  `,
  // Hasura's. Each message is the whole result, sent when it changes. A request's status is a string,
  // since requests is a view, which can't reference the statuses.
  [Backend.Hasura]: gql`
    subscription Positions($booked: trade_status_enum!, $requested: String!) {
      positions {
        instrument_id symbol latest_price net_position market_value avg_cost_basis theoretical_pnl
        limits { position_limit utilisation pending_buys pending_sells available_to_buy available_to_sell }
        trades(where: { status: { _eq: $booked } }) { id instrument_id executed_at quantity price }
        requests(where: { status: { _neq: $requested } }) { id instrument_id executed_at quantity price status }
      }
    }
  `,
};

// What each backend's message does to the grids. All three change together, so they never show
// different moments.
const SHOW_POSITIONS = {
  [Backend.Tycoworks]: (data, snapshot) => {
    const updates = data[POSITIONS];
    // A connection starts with every row, so the grids drop the rows of the one before
    if (snapshot) [positionsGridApi, tradesGridApi, requestsGridApi].forEach((api) => api.setGridOption('rowData', []));
    positionsGridApi.applyTransaction(toTransaction(updates, POSITION_KEY));
    tradesGridApi.applyTransaction(toTransaction(updates.flatMap((update) => update[TRADES]), TRADE_KEY));
    requestsGridApi.applyTransaction(toTransaction(updates.flatMap((update) => update[REQUESTS]), TRADE_KEY));
  },
  // Each grid takes the whole result, and redraws only the rows whose key is new or whose data changed
  [Backend.Hasura]: (data) => {
    const positions = data[POSITIONS];
    positionsGridApi.setGridOption('rowData', positions);
    tradesGridApi.setGridOption('rowData', positions.flatMap((position) => position[TRADES]));
    requestsGridApi.setGridOption('rowData', positions.flatMap((position) => position[REQUESTS]));
  },
};

subscribe(POSITIONS_SUBSCRIPTIONS[BACKEND], { booked: TradeStatus.Booked, requested: TradeStatus.Requested }, (data, first) => {
  SHOW_POSITIONS[BACKEND](data, first);
  offerSymbols();
});

// Show the trades and requests of the clicked position, which are already here, and put its
// instrument in the ticket
function selectPosition(position) {
  selectedPosition = position[POSITION_KEY];
  document.querySelector('#trades-title').textContent = `Trades: ${position.symbol}`;
  document.querySelector('#requests-title').textContent = `Requests: ${position.symbol}`;
  tradesGridApi.onFilterChanged();
  requestsGridApi.onFilterChanged();
  symbolSelect.value = position[POSITION_KEY];
  fillPrice();
}

// Offers the positions' instruments in the ticket. The options are replaced only when the instruments
// change, and the one chosen stays chosen.
function offerSymbols() {
  const instruments = new Map();
  positionsGridApi.forEachNode((node) => instruments.set(String(node.data[POSITION_KEY]), node.data.symbol));
  const sorted = [...instruments].sort(([, a], [, b]) => a.localeCompare(b));
  if (sorted.map(([id]) => id).join() === [...symbolSelect.options].map((option) => option.value).join()) return;
  const chosen = symbolSelect.value;
  symbolSelect.replaceChildren(...sorted.map(([id, symbol]) => new Option(symbol, id)));
  if (instruments.has(chosen)) symbolSelect.value = chosen;
  if (!priceInput.value) fillPrice();
}

// Puts the chosen instrument's last price in the ticket, to book at or to change. It's filled when an
// instrument is chosen, not as prices move, so a price typed in stays.
function fillPrice() {
  priceInput.value = positionsGridApi.getRowNode(symbolSelect.value).data.latest_price;
}

// Books a trade of the ticket's quantity, at its price
async function sendRequest(sign) {
  if (![symbolSelect, quantityInput, priceInput].every((control) => control.reportValidity())) return;
  const price = priceInput.valueAsNumber;
  const request = { instrument_id: Number(symbolSelect.value), quantity: sign * quantityInput.valueAsNumber, price };
  const symbol = symbolSelect.selectedOptions[0].text;
  buyButton.disabled = sellButton.disabled = true;
  showStatus('Sending');
  try {
    await requestTrade(ticketId, request);
    ticketId = crypto.randomUUID();
    showStatus(`Sent: ${sign > 0 ? 'buy' : 'sell'} ${quantityInput.valueAsNumber.toLocaleString()} ${symbol} at ${price}`);
  } catch (error) {
    showStatus(error.message, true);
  } finally {
    buyButton.disabled = sellButton.disabled = false;
  }
}

// Gives a pending trade its answer, as the status it sets. The buttons stay off once the call is made,
// as the result comes as a change of status, which takes the trade out of the grid or redraws its row.
async function sendAnswer(id, status, buttons) {
  buttons.forEach((button) => { button.disabled = true; });
  try {
    await answerRequest(id, status);
  } catch (error) {
    buttons.forEach((button) => { button.disabled = false; });
    showStatus(error.message, true);
  }
}

function showStatus(text, isError = false) {
  ticketStatus.textContent = text;
  ticketStatus.classList.toggle('error', isError);
}

// Turns updates into a grid transaction
function toTransaction(updates, keyField) {
  const transaction = { add: [], update: [], remove: [] };
  for (const { operation, key, data } of updates) {
    if (operation === Operation.Insert) transaction.add.push(data);
    else if (operation === Operation.Update && data) transaction.update.push(data);
    else if (operation === Operation.Delete) transaction.remove.push({ [keyField]: key });
  }
  return transaction;
}

// A timestamp as date and time text, in local time. It comes without a zone, and is in UTC.
function localTime(timestamp) {
  return timestamp ? new Date(`${timestamp}Z`).toLocaleString() : '';
}

// A request's columns, which are a trade's with its side spelled out, its notional, and its status
function getRequestsColumns() {
  const trade = tradesColumnConfig;
  return [
    { field: TRADE_KEY, ...trade[TRADE_KEY] },
    // When the request was made. A trade's time only moves when it is booked, and a booked trade isn't
    // a request.
    { field: 'executed_at', ...trade.executed_at, headerName: 'Requested At' },
    {
      headerName: 'Side',
      valueGetter: params => params.data.quantity > 0 ? 'Buy' : 'Sell',
      cellStyle: params => ({ color: signColor(params.data.quantity) })
    },
    {
      headerName: 'Quantity',
      valueGetter: params => Math.abs(params.data.quantity),
      valueFormatter: formatQuantity
    },
    { field: 'price', ...trade.price },
    {
      // The limit and the approval size are measured in notional. A buy adds to the market value, and a
      // sell takes away.
      headerName: 'Notional',
      valueGetter: params => params.data.quantity * params.data.price,
      ...getPnlColumnConfig()
    },
    {
      field: 'status',
      headerName: 'Status',
      cellStyle: params => ({ color: STATUS_COLORS[params.value] ?? 'black', fontWeight: 'bold' })
    },
    {
      // The status a second time. The grid redraws a cell only when its own value changes, so with
      // the status as its value the buttons come and go as the status changes.
      colId: 'answer',
      field: 'status',
      headerName: '',
      sortable: false,
      minWidth: 170, // room for both buttons
      cellRenderer: getAnswerButtons
    }
  ];
}

// The answer buttons for a pending trade, and nothing for any other
function getAnswerButtons(params) {
  if (params.value !== TradeStatus.Pending) return null;
  const cell = document.createElement('span');
  const buttons = ANSWERS.map(({ label, status }) => {
    const button = document.createElement('button');
    button.textContent = label;
    button.style.marginRight = '6px';
    button.addEventListener('click', () => sendAnswer(params.data[TRADE_KEY], status, buttons));
    return button;
  });
  cell.append(...buttons);
  return cell;
}

function getPositionsColumnConfig() {
  return {
    [POSITION_KEY]: { hide: true },
    symbol: { headerName: 'Symbol' },
    latest_price: {
      headerName: 'Latest Price',
      valueFormatter: formatPrice,
      cellRenderer: 'agAnimateShowChangeCellRenderer',
      minWidth: 120
    },
    net_position: {
      headerName: 'Net Position',
      valueFormatter: formatQuantity
    },
    market_value: {
      headerName: 'Market Value',
      valueFormatter: formatDollars
    },
    avg_cost_basis: {
      headerName: 'Avg Cost',
      valueFormatter: formatPrice
    },
    theoretical_pnl: {
      headerName: 'Theoretical P&L',
      ...getPnlColumnConfig()
    }
  };
}

function getLimitsColumnConfig() {
  const available = { valueFormatter: formatDollars, cellStyle: params => ({ color: params.value <= 0 ? 'red' : 'black' }) };
  return {
    position_limit: { headerName: 'Limit', valueFormatter: formatDollars },
    utilisation: { headerName: 'Used', cellRenderer: getUsedBar },
    pending_buys: { headerName: 'Pending Buys', ...getPnlColumnConfig() },
    pending_sells: { headerName: 'Pending Sells', ...getPnlColumnConfig() },
    available_to_buy: { headerName: 'Available to Buy', ...available },
    available_to_sell: { headerName: 'Available to Sell', ...available }
  };
}

function getTradesColumnConfig() {
  return {
    [TRADE_KEY]: { hide: true },
    executed_at: {
      headerName: 'Executed At',
      width: 200,
      sort: 'desc',
      valueFormatter: params => localTime(params.value)
    },
    quantity: {
      headerName: 'Quantity',
      valueFormatter: formatQuantity,
      cellStyle: params => ({ color: signColor(params.value) })
    },
    price: {
      headerName: 'Price',
      valueFormatter: formatPrice
    }
  };
}

// The share of a limit that is used, as a bar that fills from the left with the percentage on it
function getUsedBar(params) {
  if (params.value == null) return null;
  const share = Math.max(0, params.value);
  const bar = document.createElement('div');
  bar.style.cssText = 'position: relative; top: 25%; height: 50%; background: #eee; border-radius: 3px; overflow: hidden;';
  const fill = document.createElement('div');
  const color = share >= 1 ? '#e57373' : share >= 0.8 ? '#e6b566' : '#8bc48b';
  fill.style.cssText = `width: ${Math.min(share, 1) * 100}%; height: 100%; background: ${color};`;
  const label = document.createElement('span');
  label.textContent = `${Math.round(share * 100)}%`;
  label.style.cssText = 'position: absolute; inset: 0; display: flex; align-items: center; justify-content: center; font-size: 11px;';
  bar.append(fill, label);
  return bar;
}

function formatPrice(params) {
  return params.value != null ? Number(params.value).toFixed(2) : '';
}

function formatQuantity(params) {
  return params.value != null ? Number(params.value).toLocaleString() : '';
}

function formatDollars(params) {
  return params.value != null
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(params.value)
    : '';
}

function signColor(value) {
  return value > 0 ? 'green' : value < 0 ? 'red' : 'black';
}

// Dollars, coloured by their sign
function getPnlColumnConfig() {
  return {
    valueFormatter: formatDollars,
    cellStyle: params => ({ color: signColor(params.value) })
  };
}

// A grid with the settings all three share, and a line of text while it has no rows, or none that
// match its filter
function createAppGrid(selector, keyField, emptyText, options) {
  return createGrid(document.querySelector(selector), {
    overlayNoRowsTemplate: `<span style="padding: 10px">${emptyText}</span>`,
    overlayComponentParams: { noMatchingRows: { overlayText: emptyText } },
    theme: themeAlpine,
    rowData: [],
    getRowId: params => String(params.data[keyField]),
    defaultColDef: {
      resizable: true
    },
    autoSizeStrategy: {
      type: 'fitGridWidth'
    },
    ...options
  });
}

function createPositionsGrid() {
  return createAppGrid('#positions-grid', POSITION_KEY, 'No positions yet', {
    // The limits come nested in each position's row
    columnDefs: [
      {
        headerName: 'Position',
        children: positionsFields.map(field => ({ field, ...positionsColumnConfig[field] }))
      },
      {
        headerName: 'Limits',
        children: limitsFields.map(field => ({
          colId: field,
          valueGetter: params => params.data[LIMITS]?.[field],
          ...limitsColumnConfig[field]
        }))
      }
    ],
    rowSelection: { mode: 'singleRow', checkboxes: false, enableClickSelection: true },
    onRowClicked: event => selectPosition(event.data)
  });
}

// A trade and a request name their position in the same column as the position's key
function isSelectedPosition(node) {
  return node.data[POSITION_KEY] === selectedPosition;
}

function createTradesGrid() {
  return createAppGrid('#trades-grid', TRADE_KEY, 'Click a position to see its trades', {
    isExternalFilterPresent: () => true,
    doesExternalFilterPass: isSelectedPosition,
    columnDefs: tradesFields.map(field => ({ field, ...tradesColumnConfig[field] }))
  });
}

function createRequestsGrid() {
  return createAppGrid('#requests-grid', TRADE_KEY, 'No requests for the selected position', {
    columnDefs: getRequestsColumns(),
    isExternalFilterPresent: () => true,
    doesExternalFilterPass: isSelectedPosition,
    // Keeps room for the scrollbar, so the columns still fit once the rows need one
    alwaysShowVerticalScroll: true
  });
}
