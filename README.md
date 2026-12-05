# Field Service Management App

**A production web app that runs the day-to-day operations of a real plumbing & leak-detection business.**
Built, deployed and maintained end-to-end by me, and in active use by the client.

![Status](https://img.shields.io/badge/status-live%20in%20production-brightgreen)
![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6?logo=typescript&logoColor=white)
![Supabase](https://img.shields.io/badge/Supabase-Postgres%20%7C%20Auth%20%7C%20Edge%20Functions-3ECF8E?logo=supabase&logoColor=white)
![PWA](https://img.shields.io/badge/PWA-installable-5A0FC8)

> 🔒 The source code lives in a private repository because the app holds a real client's business data.
> This repository presents the project: what it does, how it is built, screenshots, and selected code samples.

---

## The problem

A small plumbing business was managing appointments, job reports, receipts and customers across WhatsApp, paper notes and spreadsheets. I worked directly with the owner to turn that into one installable mobile-first app, and I keep extending it based on his requests.

## Key features

| Area | What it does |
|------|--------------|
| **Scheduling** | Daily, weekly and calendar views; "current / next job" card; quick-add a job by pasting a WhatsApp message (date, time and address are parsed automatically from Hebrew free text) |
| **Job reports** | Multi-section work reports with findings, equipment and photos; in-app photo markup editor (draw, annotate, rotate); auto-save |
| **PDF generation** | Branded, right-to-left (Hebrew) job reports and monthly receipt summaries generated in the browser |
| **Customers** | Customer cards with job history, merge duplicate customers, archive, one-tap call / WhatsApp / navigation |
| **Payments & receipts** | Payment and invoice tracking per job, receipt storage, monthly summaries and Excel export |
| **Notifications** | Web Push reminders an hour before every appointment, sent by a scheduled server-side job |
| **Email reports** | Monthly reports emailed automatically on the 1st of each month, or on demand |
| **Users & roles** | Invite-only accounts with admin / manager roles enforced in the database (Row Level Security) |
| **Backup** | Full data and photo backup exported to a ZIP, with storage clean-up after a confirmed backup |
| **PWA** | Installable on Android and iOS, dark mode, mobile bottom navigation |

## Screenshots

> _Screens from the production app. Customer details and the client's branding are hidden; the home screen shows demo data._

| Home | New job (WhatsApp paste) | Weekly schedule | Job details |
|------|--------------------------|-----------------|-------------|
| <img src="home.png" width="200"> | <img src="new-job.png" width="200"> | <img src="week.png" width="200"> | <img src="job.png" width="200"> |

## Architecture

```mermaid
flowchart LR
    U["Mobile / Desktop<br/>(PWA)"] --> FE["React 19 + TypeScript<br/>Vite · Tailwind · Zustand"]
    FE -->|"supabase-js<br/>(JWT)"| DB[("Supabase Postgres<br/>Row Level Security")]
    FE --> ST[("Supabase Storage<br/>photos · receipts")]
    FE --> EF["Edge Functions (Deno)"]
    CRON["pg_cron"] --> EF
    EF -->|"Web Push"| U
    EF -->|"SMTP"| MAIL["Email reports"]
    EF --> DB
    FE -.->|"hosted on"| V["Vercel"]
```

- **Frontend:** React 19, TypeScript, Vite, Tailwind CSS, Zustand, React Router; jsPDF / pdf-lib for PDFs, ExcelJS for exports, JSZip for backups
- **Backend:** Supabase: PostgreSQL with Row Level Security, Auth, Storage, and 6 Edge Functions (TypeScript on Deno), scheduled with `pg_cron`
- **Database:** 30 versioned SQL migrations (schema, RLS policies, triggers, security fixes)
- **Hosting:** Vercel
- **Tooling:** Git & GitHub (130+ commits), Oxlint, AI-assisted development (ChatGPT, Claude)

## Selected code samples

| File | What it shows |
|------|---------------|
| [`whatsappParse.ts`](code-samples/whatsappParse.ts) | Parsing a casual Hebrew WhatsApp message into a date, time and address, including Hebrew-specific edge cases |
| [`jobStatus.ts`](code-samples/jobStatus.ts) | A single source of truth for job status, used by every screen, so the calendar, job page and dashboard never disagree |
| [`send-job-reminders.ts`](code-samples/send-job-reminders.ts) | Edge Function run every 5 minutes by `pg_cron`: finds upcoming jobs and sends Web Push reminders exactly once |
| [`rls-role-escalation-fix.sql`](code-samples/rls-role-escalation-fix.sql) | Finding and fixing a privilege-escalation hole at the database level with RLS and column grants |

## What I learned

- Working directly with a real user: turning vague requests into features, prioritising, and shipping fixes fast
- Designing a relational schema and securing it at the database layer, not only in the UI
- Server-side scheduled jobs, push notifications and transactional email
- Right-to-left (Hebrew) layout and PDF generation
- Owning a production system: migrations, backups and debugging live issues

---

**Yaniv Golinder** · Software Engineering student, Braude College · golinder1@gmail.com
