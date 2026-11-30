const interval = 12 * 60 * 60 * 1000;
const endpoint = 'https://api.currencyapi.com/v3/latest?base_currency=USD';

// Keep the provider's decimal precision when the runtime exposes the original JSON token.
function positiveDecimal(value) {
  const parts = /^(\d+)(?:\.(\d+))?(?:e([+-]?\d+))?$/i.exec(String(value));
  if (!parts || !Number.isFinite(Number(value)) || Number(value) <= 0) return null;
  const exponent = Number(parts[3] || 0);
  if (Math.abs(exponent) > 24 || parts[1].length + (parts[2] || '').length > 32) return null;
  const digits = parts[1] + (parts[2] || '');
  const point = parts[1].length + exponent;
  if (point <= 0) return '0.' + '0'.repeat(-point) + digits;
  if (point >= digits.length) return digits + '0'.repeat(point-digits.length);
  return digits.slice(0,point) + '.' + digits.slice(point);
}

export function parseSnapshot(text, now) {
  const payload = JSON.parse(text, (key,value,context) =>
    key === 'value' && typeof value === 'number' ? (context?.source || String(value)) : value);
  const date = Date.parse(payload?.meta?.last_updated_at);
  if (!Number.isFinite(date) || date > now + 600000 ||
      (payload.meta.base_currency && payload.meta.base_currency !== 'USD')) throw Error('Invalid rate metadata');
  const rates = {};
  for (const [code, row] of Object.entries(payload.data || {})) {
    if (!/^[A-Z]{3}$/.test(code) || row?.code !== code) continue;
    const rate = positiveDecimal(row.value);
    if (rate) rates[code] = rate;
  }
  if (Object.keys(rates).length < 2 || (rates.USD && Number(rates.USD) !== 1)) throw Error('Invalid rate data');
  rates.USD = '1';
  return {base:'USD', as_of:new Date(date).toISOString(), rates};
}

export async function refresh(env, now = Date.now(), request = fetch) {
  if (!env.CURRENCYAPI_KEY) throw Error('Missing exchange-rate credential');
  let slot = Math.floor(now / interval);
  const db = env.FX_RATES;
  const checkedAt = new Date(now).toISOString();
  let reservedEvening = false;
  // An operator can bring this evening's attempt forward once to recover an empty first-install cache.
  if (env.FX_INITIAL_RECOVERY_SLOT === String(slot) && slot % 2 === 0) {
    const reservation = await db.prepare(
      "UPDATE exchange_cache SET last_slot=?, checked_at=?, outcome='started' WHERE id=1 AND last_slot=? AND snapshot IS NULL AND outcome='provider_unavailable'"
    ).bind(slot + 1,checkedAt,slot).run();
    reservedEvening = Boolean(reservation.meta.changes);
  }
  if (reservedEvening) {
    slot += 1;
  } else {
    const claim = await db.prepare(
      "UPDATE exchange_cache SET last_slot=?, checked_at=?, outcome='started' WHERE id=1 AND last_slot < ?"
    ).bind(slot,checkedAt,slot).run();
    if (!claim.meta.changes) return;
  }
  // A failed attempt still consumes its slot so retries and overlapping jobs cannot spend another request.
  let outcome = 'provider_unavailable';
  try {
    const response = await request(endpoint, {headers:{apikey:env.CURRENCYAPI_KEY},redirect:'manual',
      signal:AbortSignal.timeout(12000)});
    if (!response.ok) { outcome = 'http_' + response.status; throw Error('Provider rejected request'); }
    outcome = 'invalid_snapshot';
    const snapshot = parseSnapshot(await response.text(), now);
    const saved = await db.prepare(
      "UPDATE exchange_cache SET as_of=?,snapshot=?,outcome='ok' WHERE id=1 AND last_slot=? AND (as_of IS NULL OR as_of<=?)"
    ).bind(snapshot.as_of,JSON.stringify(snapshot),slot,snapshot.as_of).run();
    if (!saved.meta.changes) {
      await db.prepare("UPDATE exchange_cache SET outcome='older_snapshot' WHERE id=1 AND last_slot=?").bind(slot).run();
    }
  } catch {
    await db.prepare('UPDATE exchange_cache SET outcome=? WHERE id=1 AND last_slot=?').bind(outcome,slot).run();
    throw Error('Exchange-rate refresh failed: ' + outcome);
  }
}

export default { async scheduled(_event, env) { await refresh(env); } };
