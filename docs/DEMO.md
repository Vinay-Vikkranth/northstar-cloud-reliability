# Five-minute demo: the lost reply

Everything here is fictional and local. The point to land: **an error on screen does not mean the change failed.**

Start the app with `.\.venv\Scripts\python.exe -B scripts\native.py serve` and open http://127.0.0.1:28601. Passwords are in `var/local-credentials.txt`; read them privately.

| Time | Do | Say |
|---|---|---|
| 0:00 | Sign in as `northstar.operator`. Open **Demo controls** and choose **Create a lost-reply case**. | The customer paid for Premium. Support still says Basic. The CRM owns the plan. |
| 0:45 | Choose **Investigate**. | It reads both systems and proposes one exact change. I can see it, but my role cannot approve it. |
| 1:45 | Sign out. Sign in as `northstar.approver`, open the same customer, write a reason and approve. | The approval covers this account, field, value and these revisions. If any of them moves, the repair stops. |
| 2:30 | Read **What happened**. Pause on the red step. | Support returned HTTP 500. Would you send it again? You cannot tell from the error whether it was saved. |
| 3:15 | Point to **Receipt found**, then **0 → 1** writes and revision **2 → 3**. | The worker asked support for the receipt of that exact operation. It was already saved, so nothing was sent again. |
| 4:00 | Reload the page, then copy the trace ID and search for it in `var/logs/native/*/recovery.log`. | The story comes from saved records, and one ID follows the request through the API, worker, CRM and support. |

## What it does and does not prove

- The simulator saves the change, then answers HTTP 500. That is an error after a commit, **not** a network timeout. The worker handles both through the receipt, and the timeline words them differently.
- “Exactly once” is claimed only when the receipt, write counter and revision all agree. Otherwise the page says the cause is uncertain.
- A real destination needs revision checks and receipts, or an equivalent, for this to work. Without them, a person has to compare the systems.
- The case adds one fictional customer and arms one lost reply for that account. It resets nothing. It is refused in production mode and outside the synthetic `northstar-demo` workspace. Restarting the support service before approval forgets the armed reply, and the repair then succeeds normally.

## Other cases

| Case | Result | Automated proof |
|---|---|---|
| Rejected, expired, or the CRM changed after approval | No write, and the timeline says why | `test_a_stale_or_refused_approval_writes_nothing_and_says_why` |
| Someone else writes before verification | Escalated as uncertain | `test_another_write_before_verification_is_reported_as_uncertain` |
| Worker stops after the write is saved | A new worker recovers with one write | `test_crash_after_destination_commit_replays_the_receipt` |
| CRM plan with no approved mapping | No proposal | `test_second_run_with_an_unmapped_plan_shows_the_raw_value_and_no_repair` |

`northstar.combined` can do both steps. It is a labeled local compromise, so prefer the separate users.
