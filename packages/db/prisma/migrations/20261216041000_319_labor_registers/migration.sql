CREATE TABLE "labor_roster" (
    "employee_id" TEXT NOT NULL,
    "encrypted" TEXT NOT NULL,
    "separation_requested" BOOLEAN NOT NULL DEFAULT false,
    CONSTRAINT "labor_roster_pkey" PRIMARY KEY ("employee_id"),
    CONSTRAINT "labor_roster_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE TABLE "wage_period" (
    "employee_id" TEXT NOT NULL,
    "pay_month" TEXT NOT NULL,
    "starts_on" DATE NOT NULL,
    "ends_on" DATE NOT NULL,
    "basis_days" INTEGER NOT NULL,
    "basis_minutes" INTEGER,
    "work_minutes" INTEGER,
    CONSTRAINT "wage_period_pkey" PRIMARY KEY ("employee_id","pay_month"),
    CONSTRAINT "wage_period_employee_id_fkey" FOREIGN KEY ("employee_id") REFERENCES "employee"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
