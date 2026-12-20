# Contributing to Depthbeam

Thanks for your interest in Depthbeam (the `depthwise` repository), a crypto and markets charting web app built with Next.js, TypeScript, Node.js, Express, and WebSockets.

## Before you start

- Search existing issues and pull requests before opening a new one.
- For a large change, open an issue first so the approach can be discussed.
- Do not commit secrets, API keys, personal data, or provider credentials.
- Respect the terms and attribution requirements of market-data providers and third-party libraries used by the project.

## Local development

```bash
npm install
npm run dev
```

The frontend runs at http://localhost:3000 and the backend at http://localhost:4000. Public Binance market data works without API keys; see the README and `.env.example` for optional integrations.

## Checks

Run the checks that match your change:

```bash
npm run typecheck
npm test
npm run ci
```

For browser-flow changes, also run the relevant Playwright tests:

```bash
npm run e2e
```

## Pull requests

- Keep each pull request focused on one change.
- Explain what changed, why, and how you tested it.
- Update documentation when behaviour, configuration, or data sources change.
- Include screenshots or a short recording for visible UI changes.
- Note any new data provider, licence, attribution, or terms-of-use implications.

## Reporting bugs and requesting features

Use the GitHub issue templates. For bugs, include steps to reproduce, expected and actual behaviour, browser/device details, and any relevant symbol, timeframe, and data-freshness badge shown by the app.
