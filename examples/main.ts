import type { ReportRecord } from '../src/index.js';

import { createReporter, minLevel, redact } from '../src/index.js';

const output = document.querySelector<HTMLPreElement>('#output')!;
const send = document.querySelector<HTMLButtonElement>('#send')!;

send.addEventListener('click', async () => {
  const batches: (readonly ReportRecord[])[] = [];
  const reporter = createReporter({
    batch: {},
    context: { service: 'storefront' },
    processors: [minLevel('info'), redact(['token'])],
    transport: (records) => {
      batches.push(records);
    },
  });
  const checkout = reporter.child({ tags: ['checkout'] });
  const reports = [
    checkout.event('checkout_started', { data: { cartSize: 2, token: 'sample-token' } }),
    checkout.log('debug', 'Checkout initialized'),
    checkout.error(new Error('Card declined'), { name: 'payment_declined' }),
  ];

  await reporter.close();
  const results = await Promise.all(reports);
  output.textContent = JSON.stringify({ batches, results }, null, 2);
});
