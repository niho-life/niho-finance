type YearEndSubmissionStatus = "requested" | "draft" | "submitted" | "returned" | "accepted";

/** Keep an accepted declaration locked while leaving its accounting confirmation available. */
export function yearEndPermissions(input: {
  confirmed: boolean;
  submissionStatus?: YearEndSubmissionStatus | null;
  returnRequested: boolean;
}) {
  const declarationReadOnly =
    input.confirmed ||
    input.submissionStatus === "submitted" ||
    input.submissionStatus === "accepted";
  const canConfirmYearEnd =
    !input.confirmed &&
    input.submissionStatus !== "submitted" &&
    !(input.submissionStatus === "accepted" && input.returnRequested);

  return { declarationReadOnly, canConfirmYearEnd };
}
