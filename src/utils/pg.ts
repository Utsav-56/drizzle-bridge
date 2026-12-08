import { timestamp } from "drizzle-orm/pg-core";

// export the timestamp function from pg-core so that it can be used in the same way as the timestamp function from sqlite-core
export { timestamp } from "drizzle-orm/pg-core";

// drizzle attaches metadata in the methods, and using a const object is dangerous, using function ensures that metadata is clean everytime
export function getTimeStampColumns() {
  return {
    createdAt: timestamp("created_at", {
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  };
}
