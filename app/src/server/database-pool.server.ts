import { createDatabasePool } from "@merit/db";

/** Verify the workspace role before the pool admits each new physical connection. */
export const createRuntimeDatabasePool = (connectionString: string) =>
  createDatabasePool(connectionString, (client, done) => {
    client.query<{ active: boolean }>(
      `select row_security_active('public.application_cases')
         and bool_and(row_security_active(oid)) as active
       from pg_class
       where relnamespace = 'public'::regnamespace and relkind in ('r', 'p')
         and relname not in ('app_users', 'guest_sessions', 'access_requests',
                             'access_request_limits', 'demo_entry_limits', 'pending_file_deletions')`,
      (error, result) => {
        if (error) {
          done(error);
        } else if (result.rows[0]?.active) {
          done();
        } else {
          done(new Error("The application database role must enforce workspace row security."));
        }
      },
    );
  });
