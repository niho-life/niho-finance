import type { getWorkflowRequest } from "@niho-finance/db";
import { formatDateTime } from "@/lib/format";

type Request = NonNullable<Awaited<ReturnType<typeof getWorkflowRequest>>>;
type StepStatus = Request["steps"][number]["status"];

const LABELS: Record<StepStatus, string> = {
  waiting: "前の承認のあと",
  pending: "承認待ち",
  approved: "承認",
  returned: "差戻し",
  rejected: "却下",
  skipped: "省略",
};

const MARKS: Record<StepStatus, { className: string; path?: string }> = {
  waiting: { className: "border-border-2 text-muted-2" },
  pending: { className: "border-primary text-primary", path: "M8 4.5V8l2.25 1.5" },
  approved: { className: "border-primary bg-primary text-white", path: "M4.75 8.25 7 10.5l4.25-5" },
  returned: { className: "border-danger text-danger", path: "M10.5 8h-5m2-2.25L5.25 8l2.25 2.25" },
  rejected: { className: "border-danger text-danger", path: "m5.75 5.75 4.5 4.5m0-4.5-4.5 4.5" },
  skipped: { className: "border-border-2 text-muted", path: "M5.25 8h5.5" },
};

function Mark({ status }: { status: StepStatus }) {
  const { className, path } = MARKS[status];
  return (
    <span
      aria-hidden="true"
      className={`mt-0.5 inline-flex size-5 shrink-0 items-center justify-center rounded-full border ${className}`}
    >
      {path ? (
        <svg
          viewBox="0 0 16 16"
          className="size-4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.75"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d={path} />
        </svg>
      ) : null}
    </span>
  );
}

/** The applicant, then each step: who, what happened, when and why. */
export function Progress({ request }: { request: Request }) {
  return (
    <ol className="grid gap-4">
      <li className="flex gap-3">
        <Mark status="approved" />
        <div className="min-w-0 text-sm">
          <p className="break-words font-semibold">{request.applicant.name ?? "申請者"}</p>
          <p className="text-xs text-muted">
            申請{request.submittedAt ? ` · ${formatDateTime(request.submittedAt)}` : ""}
          </p>
        </div>
      </li>
      {request.steps.map((step) => (
        <li key={step.position} className="flex gap-3">
          <Mark status={step.status} />
          <div className="min-w-0 text-sm">
            <p className="break-words font-semibold">{step.approver ?? "承認者"}</p>
            <p className="text-xs text-muted">
              {LABELS[step.status]}
              {step.decidedAt ? ` · ${formatDateTime(step.decidedAt)}` : ""}
            </p>
            {step.comment ? (
              <p className="mt-1 whitespace-pre-wrap break-words">{step.comment}</p>
            ) : null}
          </div>
        </li>
      ))}
    </ol>
  );
}
