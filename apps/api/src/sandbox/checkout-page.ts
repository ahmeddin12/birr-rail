import type { SandboxCharge } from '@birr-rail/provider-kit';
import { santimToBirr } from '@birr-rail/shared';

// Plain HTML, built on the server with every value escaped. No scripts: the page's
// Content-Security-Policy (sandbox-checkout.controller.ts) forbids them anyway.

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

const STYLE = `
  body { font-family: system-ui, sans-serif; background: #f4f4f0; color: #1d1d1b; margin: 0; }
  main { max-width: 26rem; margin: 3rem auto; padding: 1.5rem; background: #fff; border-radius: 8px; }
  .banner { background: #fff3c4; padding: 0.6rem 0.8rem; border-radius: 6px; font-size: 0.9rem; }
  .amount { font-size: 2rem; font-weight: 700; margin: 1.2rem 0 0.2rem; }
  dl { display: grid; grid-template-columns: auto 1fr; gap: 0.3rem 1rem; font-size: 0.9rem; }
  dd { margin: 0; word-break: break-all; }
  form { display: inline; }
  button { font-size: 1rem; padding: 0.6rem 1.2rem; margin: 1rem 0.5rem 0 0; border-radius: 6px;
           border: 1px solid #1d1d1b; cursor: pointer; }
  .pay { background: #1d1d1b; color: #fff; }
  .decline { background: #fff; }
`;

function layout(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body><main>
<p class="banner"><strong>Birr Rail Sandbox.</strong> A test page: no real money moves.</p>
${body}
</main></body>
</html>`;
}

const RESULT_TEXT: Record<SandboxCharge['status'], string> = {
  pending: 'Waiting for the customer.',
  succeeded: 'Payment succeeded.',
  failed: 'Payment declined.',
};

export function checkoutPage(charge: SandboxCharge): string {
  // Relative to /sandbox/checkout/, so the page works behind any path prefix.
  const base = encodeURIComponent(charge.txRef);
  const actions =
    charge.status === 'pending'
      ? `<form method="post" action="${base}/pay"><button class="pay" type="submit">Pay</button></form>
<form method="post" action="${base}/decline"><button class="decline" type="submit">Decline</button></form>`
      : `<p><strong>${RESULT_TEXT[charge.status]}</strong></p>${
          charge.returnUrl === null
            ? ''
            : `<p><a href="${escapeHtml(charge.returnUrl)}">Return to the shop</a></p>`
        }`;

  return layout(
    'Birr Rail Sandbox checkout',
    `<p class="amount">${santimToBirr(charge.amountMinor)} ETB</p>
<dl>
<dt>Reference</dt><dd>${escapeHtml(charge.txRef)}</dd>
<dt>Behaviour</dt><dd>${escapeHtml(charge.behavior)}</dd>
<dt>Status</dt><dd>${escapeHtml(charge.status)}</dd>
</dl>
${actions}`,
  );
}

export function notFoundPage(): string {
  return layout('Checkout not found', '<p>No checkout with this reference.</p>');
}
