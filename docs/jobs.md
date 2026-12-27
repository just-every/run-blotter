# Jobs and templates

Start a client's job from a template, check the week's tasks and their blockers, then carry the workflow into the next period.

## Add a client

Open **Clients & templates → Add a client**. Enter the client name, an optional EIN (nine digits), contact name and contact email. Document reminders go to this contact email.

You can also [bring in a client list](/docs/move-in) from a CSV.

## Save a template

Under **Job templates → Add a template**, set the name, recurrence, checklist steps, document requests and fixed fee. Each checklist step and document request goes on its own line. The prefilled **Quarterly sales-tax return** template is a starting point; check it against how your practice works before saving.

Choose USD or AUD and enter the fixed fee in integer cents. Use `0` for no fixed fee. USD is the default for a new installation. Monthly, quarterly and annual recurrences describe the job's period. Due dates are recorded by a person, calculated from a client deadline obligation, or set by an approved recurrence rule.

### Tasks with owners and dates

Instead of plain checklist steps, press **Add a task** for each task. A task can have:

- an **owner**: a job role (Preparer, Reviewer or Manager), or a named person. A preparer named on a task can open that job and complete their own tasks there, even when they are not its preparer; they cannot change anything else on it. Each such grant is recorded in the audit, and it lasts while a task on the job is assigned to them.
- a **due** and **start** date, in whole days before (negative) or after the work's start (its period start) or its due date. For example, `-10` days from the due date.
- an **estimate** in minutes, **instructions** and an **SOP link** (a full `https://` address).
- **Needs an attachment to complete**: the task can only be ticked off by attaching a file (up to 1 MiB).
- **Client-facing**: the task's name, due date and progress appear on the client's upload link, without its instructions.

When tasks are listed, they replace the checklist steps text.

### Recurring work

Under **Clients & templates → Recurring work → Approve a rule**, a principal or reviewer chooses a client and template, the first period (a fiscal year starts in its first month), and optionally a last period or specific months. Set how many months ahead to create each job, the due date in calendar days after the period ends, its source and the people who prepare and review the work. Select **Preview rule** to check the creation and due dates, then **Approve rule**. Blotter creates each period's job once on its hourly schedule with fresh document requests. **Run now** runs it at once. You can pause and resume a rule, skip a period with a reason, or claim an existing job for a period. Changing one job's due date is done on the job and survives future scheduler runs.

### Read a saved monthly rule

In **Clients & templates → Recurring work**, read each rule under its client and template. Names, dates and list order cannot tell you whether a template changed names or replaced another.

1. Check the months and **First period starts**. A month outside the selection has no period under this rule. Each selected month uses the first start’s day, or the last day if the month is shorter. Even in a selected month, the start may still be ahead.
2. Check **Start dates through**. A selected start on that date counts. No period starts after it, even if the rule is active. For example, a cutoff of June 10 rules out a June 15 start.
3. Check the number and range of **starts shown**. The list looks ahead 12 months plus the creation lead time from today (UTC) or the first start, whichever is later. It shows up to 12 periods, earliest first. The last row by itself cannot tell you when the rule ends.

For example, a studio plans exhibition boards for January and March only, starting January 1, 2028. It allows two months’ lead and sets the deadline five days after each period ends.

- The **January board** is scheduled for creation on November 1, 2027, and is due February 5, 2028.
- The **March board** is scheduled for creation on January 1, 2028, and is due April 5, 2028.

The February deadline belongs to January’s board. Read **Period starts**, **Planned creation** and **Rule due date** together. **Awaiting creation** means the planned creation date has arrived and the rule has yet to record a job for that period. The period itself may still be in the future.

### When a period disappears

On each refresh, count back one calendar month from today's UTC date, using the last day of the shorter month if needed. Created, claimed and skipped periods with an earlier start drop out of view. Older periods awaiting creation can still appear. A **skipped** row shows the reason. A missing row cannot tell you whether a period was skipped or a job exists.

Suppose a rule selects March and December, starting December 1, 2027. On January 1, 2028, a December 1 skip can still show its reason. On January 2, that row drops out.

- With no end date set, the next selected start is March 1, 2028.
- With starts allowed through February 29, 2028, there are no more eligible starts. The list is empty, and it can no longer tell you what happened in December.

### Dependencies, branches and exceptions

A task can also wait before it can be ticked off:

- **Waits for tasks**: the numbers of other tasks in the template (a loop of tasks waiting on each other is refused when you save).
- **Waits for accepted documents**: the numbers of the client documents the template requests; the task waits until each is accepted.
- **Waits for the client's job**: another template, until the same client's job from it is submitted for review or signed off. That is the job whose period contains this job's last day, for example the December close for a calendar-year 1040.
- **Only when question … is answered …**: add job questions (one per line: `key | question | answer, answer`). The task applies only when the question gets one of those answers; answered otherwise, it does not apply and is not needed for review.

On the job, each waiting task shows **Blocked** with what it waits for, **Ready** or **Does not apply**. When the last thing a task waits for is done, it becomes ready and its owner gets an alert. The job's reviewer, its manager or the principal can **Record an exception** with a reason: the task may then go ahead, but nothing it waited for is marked done, its own attachment is still needed and review still needs every document accepted. An exception never answers a question.

## Start a job

Under **Start a job**, choose the client and template. Enter the period start, the due date you have checked and **Where the due date comes from**. Assign a preparer and reviewer, and optionally a manager (otherwise the reviewer is the job's manager), then press **Start job**.

For example, a quarterly job starting `2026-07-01` is labeled Jul–Sep 2026. Record the applicable due date from the source you have checked; Blotter does not calculate it.

The **Jobs** tab lists visible work in progress by due date, then signed-off jobs, most recent first, with their status and outstanding checklist steps and documents. Open the job to do the work.

## Schedule work in bulk

As the principal or a reviewer, use **Clients & templates → Schedule work in bulk** to start one period's jobs for several clients at once. Choose the template, period start, due date and its source, and a default preparer and reviewer. Mark each client **Include** or **Exclude**, and override its preparer or reviewer where needed, then press **Preview**.

For each client, the preparer and reviewer come from your override, else the people on that client's last period of the template (while they are still active), else the defaults. The preview shows what will be created, which jobs already exist and are kept, and every conflict: an inactive person, someone who is not a reviewer, or a reviewer who would review their own work. Resolve or exclude each conflict, preview again and press **Commit this plan**. Blotter commits exactly the previewed plan, so if anything changed since the preview it asks you to preview again. Running the same batch again creates nothing new.

To move work between people or dates, open **Jobs → Reassign or reschedule in bulk**, tick the jobs, choose a new preparer, reviewer or due date (with its source), preview and commit. Signed-off jobs are never changed, inactive people cannot be assigned, and a job in review cannot go to the person who submitted it.

## Work through the job

The job records its client, template, people, period, due date and fixed fee. The checklist records who completed each step and when.

Each task shows its current owner and dates. Open tasks follow the job: when you move its due date or give it a new preparer (under **Reassign or reschedule in bulk**), their dates and owners change with it. A completed task keeps who completed it, when, and the owner and dates it had at that moment.

### Read a weekly checklist

In **Jobs → My week**, choose any date and press **Show week** for that Monday through Sunday. The principal can select **Whose week** to view.

1. **Identify the task.** Match the client, job, period and task number. Two periods can have the same task title. **Planned days** shows each saved placement, even for a later deadline. The task list includes open tasks due by Sunday, overdue tasks and undated tasks, with their estimates and SOP links when supplied. The total counts a task once across both lists, however many days it appears on.
2. **Check the week’s requests.** Only open requests whose current status was recorded by the end of Sunday in the firm’s time zone appear in this plan. Several tasks can wait for the same request. If its status changes at midnight on Monday, that request and its waiting mark can disappear from the earlier week. Showing the earlier week again does not reconstruct Sunday’s checklist.
3. **Check what blocks the task now.** Open its title from either list. Blotter takes you to that task in the job’s **Checklist**. Read the current reasons there, even if the plan showed no document wait. A task can still depend on another task, an answer, a different job or acceptance of a later arrival. A checked task keeps its recorded completion history.
4. **Return to the saved day.** **All jobs** refreshes the plan and returns to the same entry if it’s still there. After reloading the page or leaving Jobs, select the week again and press **Show week**.

**Jobs due** lists open jobs due by Sunday where you are the preparer, reviewer, manager or partner. A job’s **Blocked** flag groups current reasons from different tasks. If one task is ready, another can still be blocked without the job carrying that flag. Check the individual task in **Checklist**. **Overdue** compares the job’s recorded due date with today in UTC.

Collect the [client documents and review the finished job](/docs/documents-and-review) and record your time in the job’s **Time** section.

### Hand over a document checklist

1. In **Jobs**, check the period on each job. Under **Outstanding**, documents awaiting review still count until accepted. Open the job to inspect the file or see who accepted it and when.
2. Under **Reassign or reschedule in bulk**, select the periods to cover, choose the new preparer, preview and commit. Open Preparer tasks and the job's document requests follow the new preparer. Named tasks stay with the named person.
3. In **Jobs → My week**, choose the week and press **Show week** to refresh. The principal can compare both plans with **Whose week**. Each open request appears once for the preparer, even when several tasks need the same file or the job is due later. **Check for** means the file is missing. **Review** means it has arrived. Open the row and inspect **Client documents**. Accepting a file removes that request from the plan. The job itself can still be open.

If an open request is missing from an earlier week, compare its latest status time with the end of that Sunday in the firm’s time zone.

For missing files, the firm's staff notification hours give a weekday window for manual checks. The start is included and the end excluded. An overnight window belongs to the weekday it starts on. Equal times mean all day on weekdays. Check holidays and other office closures separately. The guide schedules nothing and leaves deadlines unchanged.

Planned days are personal. Completed or reassigned tasks disappear from those days. The new preparer can plan the open work on their own days. To hand it back, repeat the reassignment. Earlier placements reappear for work that is still open and belongs to that person again.

## Roll forward

As the principal or a reviewer, open **Roll forward to the next period** on the job. Record the next due date and its source, then press **Create next period's job**.

Blotter creates the next period with the same client, template and people. It refuses a second copy for that client, template and period. When the next job exists, **Open next period's job** takes you there.

## Keep the work visible to the right people

The principal and reviewers can see all jobs. A preparer sees only the jobs assigned to them. To change a person's role or remove access, use **Team & safety** as the principal.

## Client history and unresolved items

As the principal or a reviewer, open **Clients & templates**, find the client and open **History and unresolved items**. **Unresolved** lists everything still open for the client — documents to collect or review, open tasks, jobs waiting for review, open discussions and tax notices — each with the person responsible, the next action and when it is due. Filter it by owner, or use **Hand to…** to give an item to someone else: handing on a document request or a review reassigns the job's preparer or reviewer (nobody is made to review their own work), and a task is assigned to the person by name. **History** shows every recorded action on the client's work, newest first, with who did it and when, and a link to the job; search it or filter it by kind. Preparers see only the jobs they work on.
