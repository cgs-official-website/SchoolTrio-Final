CREATE TABLE "student_types" (
  "id" UUID NOT NULL PRIMARY KEY,
  "school_id" UUID NOT NULL REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" VARCHAR(150) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "student_types_school_id_id_key" ON "student_types"("school_id", "id");
CREATE UNIQUE INDEX "student_types_school_id_name_key" ON "student_types"("school_id", "name");

CREATE TABLE "student_categories" (
  "id" UUID NOT NULL PRIMARY KEY,
  "school_id" UUID NOT NULL REFERENCES "schools"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  "name" VARCHAR(150) NOT NULL,
  "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMP(3) NOT NULL
);
CREATE UNIQUE INDEX "student_categories_school_id_id_key" ON "student_categories"("school_id", "id");
CREATE UNIQUE INDEX "student_categories_school_id_name_key" ON "student_categories"("school_id", "name");