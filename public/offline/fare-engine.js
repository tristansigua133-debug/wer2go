const today = () => new Date().toISOString().slice(0, 10);
function discountAmount(fare, category, rule) {
  if (!category || !['student','senior','pwd'].includes(category)) return 0;
  const discount = rule.discountRules?.[category];
  if (!discount) return 0;
  if (typeof discount.percent === 'number') return fare * discount.percent / 100;
  if (typeof discount.amount === 'number') return discount.amount;
  return 0;
}
function round(value, method = 'nearest-cent') {
  if (method === 'nearest-quarter-peso') return Math.round((value + Number.EPSILON) * 4) / 4;
  if (method === 'nearest-peso') return Math.round(value);
  if (method === 'floor-peso') return Math.floor(value);
  if (method === 'ceil-peso') return Math.ceil(value);
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/** Calculate against actual traveled route distance or an applicable exact route matrix. */
export function calculateFare(input, allRules) {
  const date = input.travelDate || today();
  const rules = allRules.filter(r => r.verificationStatus === 'published' && r.effectiveFrom <= date && (!r.effectiveTo || r.effectiveTo >= date));
  const base = { status: 'unavailable', amount: null, currency: 'PHP', sourceStatus: 'unavailable', method: null, details: null };
  const isTricycle=input.vehicleCategory==='tricycle';
  const routeMatrix = rules.find(r => r.sourceType === 'route-matrix' && (!isTricycle||r.sourceStatus==='locally-verified') && r.routeId === input.routeId && r.vehicleCategory === input.vehicleCategory && r.geographicArea === input.geographicArea && r.fareBands?.some(b => b.fromStopId === input.fromStopId && b.toStopId === input.toStopId));
  let rule, raw, method, provenance, fareDistanceKm = null;
  if (routeMatrix) {
    const pair = routeMatrix.fareBands.find(b => b.fromStopId === input.fromStopId && b.toStopId === input.toStopId);
    rule = routeMatrix; raw = Number(pair.fare); method = 'verified route-specific matrix'; provenance = pair.sourceStatus || routeMatrix.sourceStatus || 'officially-sourced';
  } else {
    rule = rules.filter(r => r.sourceType !== 'route-matrix' && (!isTricycle||r.sourceType==='local-verified'&&r.sourceStatus==='locally-verified') && r.vehicleCategory === input.vehicleCategory && (r.geographicArea === input.geographicArea || r.geographicArea === 'Philippines'))
      .sort((a,b) => Number(b.geographicArea === input.geographicArea) - Number(a.geographicArea === input.geographicArea))[0];
    if (!rule) return { ...base, message: isTricycle?'No current locally verified LGU tricycle fare schedule applies to this area.':'No current published fare rule applies to this vehicle category and area.' };
    if (!Number.isFinite(input.routeDistanceKm) || input.routeDistanceKm < 0) return { ...base, message: 'Fare calculation needs the actual traveled distance on a verified vehicle route.' };
      // The published matrix is in whole-kilometer bands: any partial succeeding
      // kilometer uses the next row of the matrix.
      const distance = fareDistanceKm = isTricycle ? Number(input.routeDistanceKm.toFixed(3)) : Math.max(4, Math.ceil(input.routeDistanceKm));
    if (rule.fareType === 'fixed') raw = Number(rule.minimumFare);
    else if (rule.fareType === 'distance' || rule.fareType === 'banded') {
      raw = Number(rule.minimumFare || 0);
      const bands = (rule.fareBands || []).slice().sort((a,b) => a.upToKm - b.upToKm);
      if (bands.length) {
        const band = bands.find(b => distance <= b.upToKm) || bands.at(-1);
        raw = Number(band.fare);
      } else if (Number.isFinite(rule.succeedingDistanceRate)) {
        const extra = Math.max(0, distance - Number(rule.bandDistanceKm || 0));
        raw += extra * Number(rule.succeedingDistanceRate);
      } else return { ...base, message: 'This published rule has no applicable distance bands or succeeding-distance rate.' };
    } else return { ...base, message: 'Published rule has an unsupported fare method.' };
    method = 'generic fare rule applied to actual verified route distance'; provenance = rule.sourceStatus || ({ 'official-guide':'officially-sourced', 'route-matrix':'officially-sourced', 'local-verified':'locally-verified', estimated:'estimated' }[rule.sourceType] || 'unavailable');
  }
  const discount = discountAmount(raw, input.passengerCategory, rule);
  const amount = round(Math.max(0, raw - discount), rule.roundingMethod);
  return { status: 'available', amount, currency: 'PHP', sourceStatus: provenance, method, ruleId: rule.id, originalFare: raw, discount: round(discount, 'nearest-cent'), roundingMethod: rule.roundingMethod || 'nearest-cent', effectiveFrom: rule.effectiveFrom, effectiveTo: rule.effectiveTo || null, fareDistanceKm };
}
