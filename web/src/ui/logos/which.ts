import { text, thing, type Thing } from './badges';

/** One small file for each, so that only those on the screen are loaded */
const files = (all: Record<string, string>): Map<string, string> => new Map(Object.entries(all).map(([path, url]) => [path.replace(/^.*\/|\.svg$/g, ''), url]));
const FLAGS = files(import.meta.glob<string>('./flags/*.svg', { eager: true, query: '?url', import: 'default' }));

type Made = string | undefined;
const flag = (country: string): Made => FLAGS.get(country);

/** The pictures somebody added to this server, by symbol or by coin, each with a tag that changes with it. They go before ours. */
let added: Readonly<Record<string, string>> = {};
export function setAdded(pictures: Readonly<Record<string, string>>): void {
  added = pictures;
}
const addedOf = (key: string): Made => (Object.hasOwn(added, key) ? `/api/logo/${encodeURIComponent(key)}?v=${added[key]}` : undefined);

/** The country of a currency is its first two letters, but for these. */
const COUNTRY: Record<string, string> = { CNH: 'cn', EUR: 'eu' };
const flagOf = (currency: string): Made => flag(COUNTRY[currency] ?? (/^[A-Z]{3}$/.test(currency) ? currency.slice(0, 2).toLowerCase() : ''));

const BADGE: Record<string, () => string> = {
  sp: () => text('500', '#3949ab'),
  nasdaq: () => text('100', '#00796b'),
  dow: () => text('30', '#7b3fa0'),
  russell: () => text('2000', '#9c4a24'),
  composite: () => text('COMP', '#00796b'),
  vix: () => text('VIX', '#b8336a'),
  dollar: () => text('$', '#2e7d32'),
};
const years = (n: string): string => text(n, '#546e7a');
const china = (n: string): string => text(n, '#c62828');

/** "SPX NDX" → each of them to what it stands for: a badge, a thing, "@jp" a flag, "=10Y" a bond, "#300" a number of China's. */
function table(lines: Record<string, string>): Map<string, string> {
  return new Map(Object.entries(lines).flatMap(([to, codes]) => codes.split(' ').map((c): [string, string] => [c, to])));
}
function make(to: string | undefined): Made {
  if (!to) return undefined;
  if (to[0] === '@') return flag(to.slice(1));
  if (to[0] === '=') return years(to.slice(1));
  if (to[0] === '#') return china(to.slice(1));
  return BADGE[to]?.() ?? thing(to as Thing);
}

/** By their names at the index houses, OANDA and biquote */
const NAMED = table({
  sp: 'SPX GSPC US500 SPX500 SPX500USD',
  nasdaq: 'NDX US100 USTEC NAS100 NAS100USD',
  dow: 'DJI US30 US30USD',
  russell: 'RUT US2000 US2000USD',
  composite: 'IXIC',
  vix: 'VIX VIX1D VIX9D VIX3M VIX6M',
  dollar: 'DXY',
  '@jp': 'NI225 JP225 JP225USD JP225YJPY',
  '@gb': 'UKX UK100 UK100GBP',
  '@de': 'DAX DE30 DE40 DE30EUR',
  '@fr': 'CAC40 FR40 FR40EUR',
  '@eu': 'SX5E STOXX50 EU50EUR',
  '@hk': 'HSI HSTECH HSCEI HK50 HK33HKD',
  '@au': 'AUS200 AU200AUD',
  '@cn': 'CN50USD',
  '@in': 'NIFTY BANKNIFTY SENSEX',
  '@kr': 'KOSPI KOSDAQ KOSPI200',
  '@br': 'IBOV',
  oil: 'USOIL UKOIL WTICOUSD BCOUSD',
  gas: 'NATGASUSD XNGUSD',
  gold: 'GOLD',
  silver: 'SILVER',
  copper: 'XCUUSD COPPER',
  metal: 'XALUSD XZNUSD XPBUSD XNIUSD',
  grain: 'CORNUSD WHEATUSD SOYBNUSD',
  '=2Y': 'USB02YUSD',
  '=5Y': 'USB05YUSD',
  '=10Y': 'USB10YUSD',
  '=30Y': 'USB30YUSD',
});

/** The CME's, whichever of its exchanges has them */
const FUTURES = table({
  sp: 'ES MES',
  nasdaq: 'NQ MNQ',
  dow: 'YM MYM',
  russell: 'RTY M2K',
  oil: 'CL MCL QM BZ',
  gas: 'NG MNG QG',
  gold: 'GC MGC',
  silver: 'SI SIL',
  copper: 'HG MHG',
  platinum: 'PL PA',
  grain: 'ZC ZW ZS KE',
  '@jp': 'NKD NIY',
  '=2Y': 'ZT',
  '=5Y': 'ZF',
  '=10Y': 'ZN TN',
  '=30Y': 'ZB UB',
});

/** China's, by exchange and product */
const CHINA = table({
  gold: 'SHFE:AU',
  silver: 'SHFE:AG',
  copper: 'SHFE:CU INE:BC',
  platinum: 'GFEX:PT GFEX:PD',
  metal: 'SHFE:AL SHFE:ZN SHFE:PB SHFE:NI SHFE:SN SHFE:SS SHFE:AO SHFE:AD SHFE:RB SHFE:HC',
  oil: 'INE:SC INE:LU SHFE:FU SHFE:BU',
  gas: 'DCE:PG',
  grain: 'DCE:C DCE:A DCE:B DCE:RR',
  '#300': 'CFFEX:IF',
  '#50': 'CFFEX:IH',
  '#500': 'CFFEX:IC',
  '#1000': 'CFFEX:IM',
  '=2Y': 'CFFEX:TS',
  '=5Y': 'CFFEX:TF',
  '=10Y': 'CFFEX:T',
  '=30Y': 'CFFEX:TL',
});

const METAL = new Map<string, Thing>([['XAU', 'gold'], ['XAG', 'silver'], ['XPT', 'platinum'], ['XPD', 'platinum']]);
const metal = (code: string): Made => ((m) => m && thing(m))(METAL.get(code));
const QUOTE = /(?:USDT|USDC|FDUSD|TUSD|BUSD|USDE|USD|EUR|GBP|JPY|TRY|BRL|BTC|ETH|BNB)$/;

/** The coin of a pair or a perpetual: BTCUSDT, 1000PEPEUSDT.P, kPEPEUSDC.P */
function coin(code: string): Made {
  const pair = code.replace(/\.P$/, '');
  const base = pair.replace(QUOTE, '');
  if (!base || base === pair) return undefined;
  const one = addedOf(base) ?? addedOf(base.replace(/^(?:10{3,6}|k)(?=[A-Z])/, ''));
  return one ?? metal(base) ?? flagOf(base);
}

/** What Bitget's perpetuals have besides coins and shares */
const BITGET = table({ oil: 'CL BZ', gas: 'NATGAS', copper: 'COPPER', sp: 'SP500', nasdaq: 'NDX100', dollar: 'DXY', '@jp': 'JP225', '@hk': 'HSI', '@kr': 'KR200' });

/** Two currencies, a metal in one, an index or a raw material by its name */
function other(code: string): string[] {
  const name = code.replace(/_X\d+$/, '');
  const known = make(NAMED.get(name));
  if (known) return [known];
  const yields = /^US0?(\d\d?[YM])$/.exec(name);
  if (yields) return [years(yields[1])];
  const pair = /^([A-Z]{3})([A-Z]{3})$/.exec(name);
  if (!pair) return [];
  const ore = metal(pair[1]);
  if (ore) return [ore];
  const [a, b] = [flagOf(pair[1]), flagOf(pair[2])];
  return a && b ? [a, b] : [];
}

const one = (made: Made): string[] => (made ? [made] : []);

/** Pictures of a symbol: none, then it keeps its letter; one; or two for a pair of currencies. */
export function picturesOf(symbol: string): string[] {
  const m = /^(?:([A-Za-z_]+):)?([A-Za-z0-9.!&_-]+)$/.exec(symbol);
  if (!m) return []; // a formula
  const code = m[2];
  const prefix = (m[1] ?? '').toUpperCase();
  const own = m[1] ? addedOf(symbol) : undefined;
  if (own) return [own];
  // Of a share or a fund only the server knows whether there is one.
  const share = [`/api/logo/${encodeURIComponent(symbol)}`];
  switch (prefix) {
    case '':
    case 'BITSTAMP':
    case 'BYBIT':
    case 'MEXC':
    case 'BITGET':
    case 'HYPERLIQUID': {
      // One that was added goes before the badges.
      const made = coin(code) ?? (prefix === 'BITGET' && code.endsWith('.P') ? make(BITGET.get(code.replace(/USDT\.P$/, ''))) : undefined);
      if (made) return [made];
      // The server has the pictures of coins.
      const pair = code.replace(/\.P$/, '');
      return pair.replace(QUOTE, '') !== '' && QUOTE.test(pair) ? share : [];
    }
    case 'CME': {
      const root = code.replace(/\d!$|(?<=..)[FGHJKMNQUVXZ]\d{1,4}$/, '');
      return one(addedOf(`CME:${root}`) ?? make(FUTURES.get(root)));
    }
    case 'SHFE':
    case 'INE':
    case 'DCE':
    case 'CZCE':
    case 'CFFEX':
    case 'GFEX':
      return one(make(CHINA.get(`${prefix}:${code.replace(/\d+!?$/, '').toUpperCase()}`)));
    case 'SSE':
      return code === '000300' ? [china('300')] : /^000/.test(code) ? one(flag('cn')) : share;
    case 'SZSE':
      return /^399/.test(code) ? one(flag('cn')) : share;
    case 'HKEX':
    case 'KRX':
    case 'NSE':
    case 'BSE':
    case 'BMFBOVESPA': {
      const to = NAMED.get(code);
      return to?.startsWith('@') ? one(make(to)) : share;
    }
    case 'TVC':
    case 'CBOE':
    case 'FX':
    case 'OANDA':
    case 'BIQUOTE':
    case 'BQ': {
      const found = other(code);
      return found.length > 0 ? found : one(coin(code));
    }
    default:
      return share;
  }
}
