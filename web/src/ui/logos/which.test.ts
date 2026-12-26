import { afterEach, describe, expect, it } from 'vitest';
import { picturesOf, setAdded } from './which';

/** What a picture shows, in short: the words in it, the name of its file, or its two colours. */
const short = (url: string): string => {
  if (!url.startsWith('data:')) return url.replace(/^.*\/logos\/|\.svg.*$/g, '');
  const svg = decodeURIComponent(url);
  return />([^<]+)<\/text>/.exec(svg)?.[1] ?? [...svg.matchAll(/fill="(#\w+)"/g)].map((m) => m[1]).join(' ');
};
const show = (symbol: string): string => picturesOf(symbol).map(short).join(' + ');
const [gold, silver, oil, grain] = ['CME:GC', 'CME:SI', 'CME:CL', 'DCE:c'].map(show);

describe('pictures of a symbol', () => {
  it('asks our server about shares and funds of any exchange', () => {
    expect(picturesOf('US:AAPL')).toEqual(['/api/logo/US%3AAAPL']);
    expect(picturesOf('US:BRK-B')).toEqual(['/api/logo/US%3ABRK-B']);
    for (const s of ['HKEX:00700', 'KRX:000660', 'SSE:600795', 'SZSE:000001', 'NSE:M&M', 'TSE:7203', 'LSE:VOD']) expect(picturesOf(s)).toEqual([`/api/logo/${encodeURIComponent(s)}`]);
  });

  it('has numbers and flags for indices and their futures', () => {
    expect(['TVC:SPX', 'CME:ES', 'CME:NQ', 'CME:NQ2!', 'CME:MNQ', 'TVC:DJI', 'CME:M2K', 'CBOE:VIX', 'TVC:DXY', 'TVC:IXIC'].map(show)).toEqual(['500', '500', '100', '100', '100', '30', '2000', 'VIX', '$', 'COMP']);
    expect(['TVC:NI225', 'TVC:UKX', 'HKEX:HSI', 'KRX:KOSPI', 'SSE:000001', 'SZSE:399006', 'SSE:000300', 'NSE:NIFTY', 'BMFBOVESPA:IBOV', 'Oanda:DE30EUR'].map(show)).toEqual(['flags/jp', 'flags/gb', 'flags/hk', 'flags/kr', 'flags/cn', 'flags/cn', '300', 'flags/in', 'flags/br', 'flags/de']);
    expect(['TVC:US10Y', 'TVC:US02Y', 'TVC:US03M', 'CME:ZN', 'CFFEX:T2606'].map(show)).toEqual(['10Y', '2Y', '3M', '10Y', '10Y']);
    // China's 500 is not the one of the S&P.
    expect(show('CFFEX:IC')).toBe('500');
    expect(picturesOf('CFFEX:IC')).not.toEqual(picturesOf('TVC:SPX'));
  });

  it('knows raw materials by any of their names', () => {
    expect(['Oanda:XAUUSD', 'SHFE:au', 'SHFE:au2606', 'Biquote:XAUUSD', 'XAUUSDT.P'].map(show)).toEqual([gold, gold, gold, gold, gold]);
    expect([show('SHFE:ag2612'), show('Biquote:UKOIL'), show('INE:sc'), show('CME:ZW'), show('CME:CLZ26')]).toEqual([silver, oil, oil, grain, oil]);
    expect(new Set([gold, silver, oil, grain]).size).toBe(4);
  });

  it('asks our server about coins, but draws currencies and raw materials', () => {
    for (const c of ['BITSTAMP:BTCUSD', 'BTCUSDT', 'BYBIT:ETHUSDT.P', '1000PEPEUSDT.P', 'HYPERLIQUID:kPEPEUSDC.P', 'BITGET:AAPLUSDT.P']) expect(picturesOf(c)).toEqual([`/api/logo/${encodeURIComponent(c)}`]);
    expect(['EURUSDT', 'BITGET:CLUSDT.P', 'BITGET:SP500USDT.P', 'BITGET:XAUUSDT.P'].map(show)).toEqual(['flags/eu', oil, '500', gold]);
    expect(['BTC', ''].map(show)).toEqual(['', '']);
  });

  describe('with pictures that were added to the server', () => {
    afterEach(() => setAdded({}));

    it('takes them before its own, a coin on every exchange', () => {
      setAdded({ BTC: 'a1', PEPE: 'a2', 'US:AAPL': 'a3', 'TVC:SPX': 'a4', 'CME:CL': 'a5', 'BYBIT:ETHUSDT': 'a6', 'FX:EURUSD': 'a7' });
      const btc = ['/api/logo/BTC?v=a1'];
      for (const s of ['BTCUSDT', 'BITSTAMP:BTCUSD', 'BYBIT:BTCUSDT.P', 'Biquote:BTCUSD']) expect(picturesOf(s)).toEqual(btc);
      for (const s of ['PEPEUSDT', '1000PEPEUSDT.P', 'HYPERLIQUID:kPEPEUSDC.P']) expect(picturesOf(s)).toEqual(['/api/logo/PEPE?v=a2']);
      expect(['US:AAPL', 'TVC:SPX', 'CME:CL', 'CME:CL2!', 'CME:CLZ26', 'BYBIT:ETHUSDT', 'FX:EURUSD'].map((s) => picturesOf(s).join())).toEqual([
        '/api/logo/US%3AAAPL?v=a3', '/api/logo/TVC%3ASPX?v=a4', '/api/logo/CME%3ACL?v=a5', '/api/logo/CME%3ACL?v=a5', '/api/logo/CME%3ACL?v=a5', '/api/logo/BYBIT%3AETHUSDT?v=a6', '/api/logo/FX%3AEURUSD?v=a7',
      ]);
    });

    it('takes them before the badges of raw materials that an exchange of coins has', () => {
      expect(picturesOf('BITGET:CLUSDT.P')[0]).toMatch(/^data:/);
      setAdded({ CL: 'a1' });
      expect(picturesOf('BITGET:CLUSDT.P')).toEqual(['/api/logo/CL?v=a1']);
    });

    it('leaves the others as they are', () => {
      setAdded({ BTC: 'a1', ETH: 'a2' });
      expect(['US:BTC', 'BTCDOMUSDT', 'ETHBTC', 'XRPUSDT', 'EURUSDT', 'BTCUSDT/ETHUSDT', 'constructor', 'toStringUSDT'].map((s) => picturesOf(s).join())).toEqual([
        '/api/logo/US%3ABTC', '/api/logo/BTCDOMUSDT', '/api/logo/ETH?v=a2', '/api/logo/XRPUSDT', picturesOf('EURUSDT').join(), '', '', '/api/logo/toStringUSDT',
      ]);
    });
  });

  it('shows both currencies of a pair, or the letter where one flag is missing', () => {
    expect(['FX:EURUSD', 'FX:USDCNH', 'Oanda:GBPJPY'].map(show)).toEqual(['flags/eu + flags/us', 'flags/us + flags/cn', 'flags/gb + flags/jp']);
    expect(show('Oanda:USDXOF')).toBe('');
  });

  it('leaves formulas and what is no share to the letter', () => {
    expect(['US:AAPL/US:MSFT', 'BTCUSDT/ETHUSDT', 'US:AAPL-US:MSFT', '2*TVC:SPX', 'TVC:NOTHING'].map(show)).toEqual(['', '', '', '', '']);
  });
});
