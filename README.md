# ARSÈNE Shift Timesheet

A static web application with Supabase Auth, PostgreSQL and an Edge Function for account provisioning. Employees schedule their own shifts, record work, request time off and download personal reports. Admins manage organisation-wide records and configuration.

## Set up a fresh project

1. Create a Supabase project. In **Authentication → Providers**, enable Email and turn **Allow new users to sign up** off.
2. Run `schema.sql` in the SQL Editor. In **Authentication → Users**, create or invite the initial administrator from the Supabase dashboard. The baseline creates an inactive employee profile. Promote the intended account in the SQL Editor, using its Auth user ID.

   ```sql
   update public.profiles
   set role = 'admin', active = true
   where id = 'REPLACE_WITH_AUTH_USER_UUID';
   ```

3. Run `migrate_v6.sql`. It installs the access rules and admin-only account provisioning.
4. Run `migrate_v7.sql`. It makes the Team / vertical field on a shift optional.
5. Run `migrate_v8.sql`. It moves the Task Code (project) picker from the shift to each activity.
6. Run `migrate_v9.sql`. It adds admin deletion of setup entries and people.
7. Set the project URL and public anon key in `config.js`. The service-role key belongs only in the Supabase Edge Function environment.
8. Complete the Auth email and Edge Function configuration below, then publish the static files. The site has no build command.

## Upgrade an existing project

Back up the database, confirm the intended administrator accounts in **Authentication → Users** and `public.profiles`, and verify that public signups are disabled. Apply any pending older migrations in order, from `migrate_v2.sql` through `migrate_v5.sql`. Apply `migrate_v6.sql` once, then `migrate_v7.sql`, then `migrate_v8.sql`, then `migrate_v9.sql`, then update the Edge Function and the static site together.

The migration copies dated roster shifts and their activities, including dated overnight shifts, into the new tables. Existing approved requests retain an hour allocation based on the schedule available at migration time. Previous employee allocations become dated entitlement records. Existing employees initially use the **Regular Employee** category. Admins can assign another category and explicitly apply its policy. Undated template assignments appear as planned time in the calendar and remain available as defaults for recording shifts.

## Configure password links

Set the deployed site URL in Supabase under **Authentication → URL Configuration** and add it to the allowed redirect URLs. Configure custom SMTP so Auth can send to your employees. The Auth **Reset Password** template supplies both first-time and later password links. Use wording that covers both cases and retain the Supabase confirmation URL in the template.

```sh
supabase link --project-ref YOUR_PROJECT_REF
supabase secrets set TIMESHEET_SITE_URL=https://your-timesheet.example.com/
supabase functions deploy admin-users
```

In **Team & setup → People**, create an account and select its category. Supabase sends the employee a one-time password link. The database gates application access until the employee saves their password. **Accepted** means Supabase accepted the email request. Synchronous errors appear in the employee's setup record. For bounces or delayed delivery, check the SMTP provider's logs. Admins can resend the link from the employee's record.

Existing Microsoft sign-ins can be enabled through the optional `MICROSOFT_LOGIN` setting and the Supabase Azure provider. Users require an existing, active timesheet profile.

## Operating defaults

- **Leave policies.** Configure each leave period's start and end dates under **Team & setup → Leave policy**. The initial period is the calendar year and can be changed while unused. Add category entitlement versions with effective dates and choose whether they apply to new employees, all current employees in a category, or selected current employees. Existing individual overrides remain in effect across category changes for the applicable period. Entitlement values are configured by Admin. Unused hours are scoped to their period. An Admin can include a carry-forward adjustment in an individual override for the next period.
- **Schedules.** New shift and time-off entries use same-day times. Working days, daily time-off limits and regular hours are configurable for each employee. Existing overnight shift records remain visible and reportable on the date the shift began.
- **Time off.** Pending requests reserve their time and hold any applicable leave hours. An Admin approves, rejects, requests correction or cancels. An approved request can be reduced or cancelled with a recorded reason. Hourly permission requires approval and is tracked separately from leave entitlement. Status notifications are delivered in the app.
- **Work and projects.** Record activities against a saved shift. Productive hours come from activity codes marked as counting toward worked time. Breaks and unallocated shift time are tracked separately. Digital Solutions starts with required project selection. Admins can change the rule per team and configure the project list and team activity mappings.
- **Deleting.** Admins can delete activity codes, Task Codes, teams, employee categories, leave types and leave years. An entry that recorded work or time off still refers to cannot be deleted; set it Inactive instead. Deleting a person permanently erases their sign-in and all of their records, after the admin types their email to confirm.
- **Excel.** The Dashboard opens first with Excel filter controls that refine the records included in the export. It recalculates six KPIs and five charts from the detailed worksheet. The workbook also includes overall, employee, activity and project summaries.

## Local database regression checks

Run the following against an empty, disposable PostgreSQL cluster as a database administrator. The fixture creates stub Auth roles and tables for the RLS tests.

```sh
psql -X -v ON_ERROR_STOP=1 -f tests/test-auth.sql -f schema.sql -f tests/test-admin.sql -f migrate_v6.sql -f tests/workflow.sql
```

To check historical backfills, add `-f tests/legacy-before.sql` before the migration and `-f tests/legacy-after.sql` immediately after it.
