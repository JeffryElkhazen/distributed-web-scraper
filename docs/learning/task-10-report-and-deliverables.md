# Task 10 — Final Report, README & Demo Video Preparation

## Goal

Assemble all remaining graded deliverables so the repository is submission-ready: a comprehensive root `README.md`, a complete technical report draft covering all 7 required sections (`docs/report/phase1-report.md`), and a timed <=10-minute narrated video walkthrough script (`docs/report/demo-video-script.md`).

---

## Files Created / Updated

| File                               | Purpose                                                                                                                                                                                                                                                      |
| :--------------------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `README.md`                        | One-command startup (`docker compose up --build`), scaling (`--scale worker=4`), bonus autoscaler (`--profile autoscale`), test/benchmark/export commands, and workspace map                                                                                 |
| `docs/report/phase1-report.md`     | Ready-to-export PDF report containing all 7 required sections (theme/sites, architecture & URL lifecycle diagrams, `docker kill` sequence diagram, ER/versioning model, tech justifications, fault-tolerance & scaling benchmark analysis, compliance table) |
| `docs/report/demo-video-script.md` | Timestamped ~9-minute demo script with copy-paste commands covering every graded failure, scaling, versioning, and RBAC scenario                                                                                                                             |

---

## Final Submission Checklist (Once Docker Desktop Is Installed)

1. Install & start **Docker Desktop**, then run:
   ```powershell
   cp .env.example .env
   docker compose up -d --build --scale worker=4
   ```
2. Run the 550-page scaling benchmark (`1, 2, 4` workers) and copy the generated table & chart from `exports/benchmark-report.md` into Section 6.2 of `docs/report/phase1-report.md`:
   ```powershell
   npm run benchmark:scaling
   ```
3. Crawl all 3 sites (100+ documents each) plus a multi-version mutable page, then generate your sample export:
   ```powershell
   npm run export:sample
   ```
4. Export `docs/report/phase1-report.md` to PDF (e.g., VS Code Markdown PDF extension or browser print).
5. Record your <=10-minute narrated demo following `docs/report/demo-video-script.md`.
6. Push your Git repository to GitHub/GitLab and verify the `.github/workflows/ci.yml` badge turns green!
