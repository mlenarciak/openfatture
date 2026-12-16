/** Curated RF19 examples, with amounts in cents. These values are checked against derive() in the web tests. */
export const fees = {
  small: { fee: 6000, surcharge: 240, duty: 0 },
  standard: { fee: 100000, surcharge: 4000, duty: 200 },
  large: { fee: 250000, surcharge: 10000, duty: 200 },
};

export function exampleInvoice(selection: keyof typeof fees, recharge: boolean, chargeDuty: boolean) {
  const sample = fees[selection];
  const surcharge = recharge ? sample.surcharge : 0;
  const duty = chargeDuty ? sample.duty : 0;
  return { fee: sample.fee, surcharge, duty, total: sample.fee + surcharge + duty };
}
