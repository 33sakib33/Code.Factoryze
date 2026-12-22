# Online contests

Implemented 2026-12-22. Not deployed. Judging is off by default.

A contest is the classroom lab's mechanism on the public service: the same bugs, clock and token budget for everyone, hidden checks that never reach a player's computer, and a public board. The backend owns the rules, the API and administration; see `docs/contests.md` in the Factoryze-Backend repository. This page covers the desktop app and the judge.

## In the app

- **Contests** is on Home and in the File menu. Home also shows one contest that matters now: a live one you joined, any live one, or one that starts within a week.
- **Get ready** takes three steps on the contest page: sign in, join with a name for the standings, and choose the agent's model. Each step opens over the contest and returns to it.
- **Solve** opens the ordinary attempt workbench. The title bar shows the contest, the problem letter and the time left. The brief shows the problems as A, B, C, with a link to the standings.
- **Submit** saves the files and sends a snapshot. The verdict says how many hidden checks passed. The check names appear after the contest.
- **Restore starter files** puts the original files back and moves yours to `.factoryze-backup-<time>/`, which is never submitted. Tokens stay counted.

Each problem has one workspace per computer, so opening it again returns to your files. `contest-attempts.json` in the data directory records which workspaces belong to a contest.

The countdown follows the server's clock. The agent uses Factoryze credits in a contest, because the gateway counts the tokens; a personal API key is refused. Without credit you can still solve by hand. Local practice grading and changes to the budget are blocked for contest problems.

## Run the judge

The judge leases submissions from the backend's loopback listener and grades each in Docker with the lab grader. It never runs player code natively. Prepare Docker as in [Docker grading](docker-grading.md), then:

```sh
pnpm docker:build
pnpm docker:check
```

| Setting | Meaning |
| --- | --- |
| `FACTORYZE_CONTEST_JUDGE=1` | Required. The judge does not start without it. |
| `FACTORYZE_CONTEST_JUDGE_URL` | The backend's `CONTESTS_JUDGE_ADDR` as a URL, for example `http://127.0.0.1:8093`. Plain HTTP is accepted only on loopback. |
| `FACTORYZE_CONTEST_JUDGE_TOKEN` or `…_TOKEN_FILE` | The backend's `CONTESTS_JUDGE_TOKEN`. |
| `FACTORYZE_CONTEST_JUDGE_IMAGE` | The `sha256:…` image id from `dist/docker-grader-image.txt`. |
| `FACTORYZE_CONTEST_JUDGE_STATE` | An absolute path to a private folder used by this judge only. |
| `FACTORYZE_CONTEST_JUDGE_HEALTH_FILE` | Optional. Rewritten while the judge is working, for a health check. |
| `FACTORYZE_DOCKER_COMMAND` | Optional. A trusted Docker executable. |

```sh
pnpm contest:judge
```

It prints `Contest judge ready.` and grades one submission at a time. A second judge with its own state folder shares the queue. If a judge stops, its lease ends after 30 seconds and the submission returns to the queue. A Docker fault is recorded as a failed judgement, never as a wrong answer; choose **Judge again** in Admin once Docker is healthy.

## Limits

- A player can use another AI outside the app, or a changed client. The board ranks what the gateway measured.
- Player code shares a Python process with each hidden check, as in the lab. See [the isolation limits](docker-grading.md#isolation-policy-and-limits).
- Do not attach prizes, grades or hiring decisions without a separate review.
- Problems use the standard library only, because the grader image has no other packages.
