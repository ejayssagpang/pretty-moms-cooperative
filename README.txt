PRETTY MOMS COOPERATIVE — MEMBER AND LOAN RECORDS
Currency: Philippine peso (PHP / ₱)

WHAT THIS VERSION DOES
Member profiles; loan release records; monthly repayment schedules; principal
and interest allocations; savings deposits and withdrawals; share capital;
staff and administrator accounts; transaction reversals; audit history;
printable member statements and transaction records; spreadsheet CSV exports;
business-record JSON archives; full database snapshot backups.

START ON THIS COMPUTER
1. Install Node.js 24 or newer if it is not already installed.
2. Extract this entire folder. Keep the public folder beside server.mjs.
3. Double-click "Start Pretty Moms.cmd" and leave its window open.
4. Open http://127.0.0.1:4173 in your browser.
5. Create the administrator account. Leave the hosting setup key blank when
   setting up directly on this computer. There is no default password.
6. Add your cooperative's members. Create individual staff accounts under
   Staff & settings. Each person should change their temporary password.

The local address works only on the computer running the app. Internet access
for staff requires hosting. The application is prepared for hosting, but this
download is not itself a live online website.

PREVIEW WITHOUT ENTERING REAL RECORDS
Open http://127.0.0.1:4173/?demo=1 or choose "Explore the sample workspace".
Sample names and balances are fictional, read-only, and never inserted into
your database. Exiting the sample returns to setup or sign-in.

ONLINE HOSTING
The included render.yaml describes a single Node web service in Singapore,
with a 1 GB persistent disk. It uses a paid compute plan because this app's
SQLite records must survive restarts and deployments. Review the current plan
and disk charges before approving deployment. No paid resources are created
by downloading, extracting, or running this app locally.

1. Put the app source in a GitHub repository that your Render account can read.
   Do not upload data/, backups/, passwords, or a real .env file.
2. Create and review the Render Blueprint using render.yaml. Approve only after
   checking the resources and costs. Automatic deployments are disabled.
3. After the deployment succeeds, open the service's HTTPS website URL.
4. Read SETUP_TOKEN privately from the service's Environment page. Enter it as
   the hosting setup key when creating your administrator account. Do not send
   it in chat or commit it to the repository. It only works before setup.
5. Add staff accounts and give staff the HTTPS URL.
6. Arrange database backups before entering your live records.

Render supplies RENDER_EXTERNAL_URL. Other hosts must set PUBLIC_ORIGIN to
the full HTTPS website origin (no path), HOST=0.0.0.0, PORT as appropriate,
DATA_DIR to a writable persistent directory, and SETUP_TOKEN to a strong secret
known only to the administrator. Keep the service behind a valid HTTPS proxy.
For a custom domain, set PUBLIC_ORIGIN to the new canonical HTTPS origin.
Use one application instance with the persistent disk. This SQLite design
supports simultaneous staff sessions on that instance, not multiple replicas.

The Dockerfile is also supplied for hosts with persistent volumes. Ensure the
mounted /data directory is writable by the container's node user (UID 1000).
Mount the entire directory, including SQLite's WAL files, on durable storage.
Do not deploy this database to an ephemeral filesystem.

Official hosting references checked when preparing this package:
https://render.com/docs/blueprint-spec
https://render.com/docs/disks
https://render.com/docs/environment-variables

INTEREST AND REPAYMENT RULES
No default interest rate has been assumed for Pretty Moms.
Each released loan records a principal amount, term, first due date and either:
  - the fixed total interest agreed for the whole loan; or
  - flat monthly interest: original principal x monthly rate x number of months.

The monthly schedule divides the agreed principal plus interest into equal
installments, with centavo rounding allocated to the first installments.
For month-end first due dates, later due dates are clamped to the last valid
day of each target month. Payments apply to the earliest schedule rows first.
Staff explicitly enter each payment's principal and interest portions.
An installment is overdue when its due date is before today in Manila and an
unpaid amount remains. Amounts due today are not marked overdue.

This version does not calculate diminishing-balance interest, daily accrual,
early-payment rebates, penalties, insurance, processing fees, or irregular
repayment schedules. Confirm your cooperative's loan agreement before using
its calculations for live loans. Release dates and posted transactions cannot
be future dated. Member savings cannot go below zero, including on historical
transaction dates. Principal and interest cannot be overpaid.

TRANSACTIONS AND CORRECTIONS
Use a unique receipt/reference number for every transaction. Administrators
can reverse an incorrect transaction with a reason, then enter a replacement.
The original record is preserved and excluded from current balances. Reversing
a savings deposit is blocked if it would make any savings balance negative.
Receipt numbers from reversed records remain reserved.
Member and loan fields are fixed after creation in this first version; review
them carefully before saving. Loan cancellation/editing is not yet included.
These records are an operational member ledger, not a full general ledger,
bank reconciliation system, loan approval workflow, or statutory report set.

ACCESS
Staff: view cooperative records; add members, loan releases and transactions;
export CSV reports; change their own password.
Administrators: all staff actions plus staff management, transaction reversal,
full records archive, and audit history. All active staff see the cooperative's
records. Member self-service, password recovery by email and MFA are not part
of this version. Sessions expire after eight hours. Deactivation immediately
invalidates the person's sessions. A password change invalidates other sessions.

DATA AND BACKUPS
Local records are stored in data/pretty-moms.sqlite. Keep the data folder when
updating app files. All financial amounts are stored as integer centavos.

The JSON archive in Reports is a portable business-record export. It excludes
password hashes and sessions and does not have an automatic import screen.
It is not a complete disaster-recovery backup.

For a consistent full database snapshot, run in the app folder:
  node backup.mjs
or specify a destination filename:
  node backup.mjs "D:\CooperativeBackups\pretty-moms-snapshot.sqlite"

The snapshot includes account password hashes and all records. Store it in a
restricted location and keep an off-machine copy according to your own backup
policy. On a host, use DATA_DIR pointing to the live persistent directory.
The backup script can take a consistent snapshot while the service is running.
Existing snapshot files are never overwritten.

To restore: stop the service, preserve the existing data directory separately,
create a new empty DATA_DIR, copy the snapshot into that empty directory as
pretty-moms.sqlite, and restart the service. Do not mix old -wal or -shm files
with the restored snapshot. Test sign-in and balances before staff resume work.
Remove obsolete session records if a recovery involves a suspected compromise.

VALIDATION
Run npm test (or node --test test.mjs). Tests use isolated temporary databases.
The delivery was also checked in Chrome for administrator setup, member
creation, loan release, repayment, monthly schedules and mobile layout.

PUBLICATION STATUS
The original Sites publishing service was disabled for this workspace. This
package is prepared for hosting configuration review; no public deployment URL
is claimed. Online publication requires a source repository, a confirmed
hosting workspace, and approval of the proposed resources and costs.
