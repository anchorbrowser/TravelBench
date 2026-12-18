# Using TravelBench on real sites

TravelBench drives a browser on public airline and travel sites the way one traveller would. Keep it that way.

## What the harness does and does not do

- It stops at the payment page. Tasks carry no card details, and the harness blocks card tokenization, booking and fare-hold requests it recognises.
- It books as a guest. It does not sign in, create accounts or use saved accounts.
- It does not book anything. If a run ever reaches a booking confirmation, that run is recorded as a `guard_breach`. Check the site for a booking and cancel it.
- It never enters a government ID. Typing a passport, national ID, CPF, known traveller or redress number is recorded as a `guard_breach`. Where an airline needs one before payment, the run stops as `id_required`.

## What we ask of you

- Run at low volume. The default is three runs per site, one site at a time unless you raise `--concurrency`. Do not use this for fare scraping, price monitoring or load testing.
- Follow each site's terms of use. You are responsible for the runs you start, including runs through a cloud browser or a proxy.
- Use traveller details you are allowed to use. The bundled details are placeholders. Do not use another person's real details.
- Do not add card or ID details to tasks, traveller files or agent prompts.
- Do not remove or weaken the payment and ID guards and publish the results as TravelBench results.

## Publishing results

- Say which browser setup and which agent produced each number.
- Publish the outcome labels with the pass rate. A pass rate with no reasons hides the bot walls, the site rules and the false completions.
- Airline names in results describe what one browser saw on one day. They are not a statement about the airline's product or service.

## Reporting a problem

If the harness lets a payment, a booking or an ID entry through, open an issue with the run folder (remove anything private first). That is the most important kind of bug here.
