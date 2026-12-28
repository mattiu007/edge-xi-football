# Edge XI

Edge XI is a web-only football and basketball sports-intelligence platform. It presents fixtures, historical results, statistical probability analysis, confidence and model-performance reporting. It does not place bets, connect to bookmaker accounts, or run a Telegram bot.

## Product scope

- **Football:** broad international competition coverage. Competition support is not restricted to the leagues represented in any one historical dataset.
- **Basketball:** NBA, NBL Australia, EuroLeague and EuroCup.
- **Football research markets:** 1X2; total goals Over 1.5, 2.5 and 3.5; home-team goals Over 0.5, 1.5 and 2.5; away-team goals Over 0.5, 1.5 and 2.5; and Both Teams To Score.
- **Basketball markets:** full-game home/away moneyline and home, away and combined points-over markets for the agreed game periods.

## Data and modelling

- Historical results are combined from audited public datasets and supported provider feeds.
- Public-source imports retain source attribution and are designed to be resumable.
- Football's Poisson baseline uses only strictly earlier completed matches and a chronological validation/holdout split.
- Model evaluation reports accuracy, Brier score, log loss, goal-market scores and reliability diagnostics.
- Reliability diagnostics describe probability quality; they do not automatically transform or publish probabilities.
- Research evaluations do not automatically publish predictions. Publication remains subject to model governance and sufficient evidence.

## Development and safety

- Neon Preview is the development database. Production data is not changed without explicit approval.
- Historical import actions that write data require the app's Preview-only authorization controls.
- Read-only API routes use GET. Import/admin routes are separate and enforce their own method, token, environment and confirmation checks.
- Do not run schema migrations or change Production as part of ordinary Preview development.

## Local checks

```bash
npm install
npm test
npm run build
```

The Vercel project uses Node.js 20 or newer. Configure a local database connection before starting the Vercel development server with `npm run dev`.
