/** The same two lines for document previews, confirmation and PDF (18 §16). */
export function recipientAddressee(
  name: string,
  contactName: string | null,
  organizationHonorific: "御中" | "様",
) {
  if (!name) return { name: "", contactLine: null };
  const contact = contactName?.trim();
  return contact
    ? {
        name,
        contactLine: `ご担当\u3000${contact}${contact.endsWith("様") ? "" : "様"}`,
      }
    : { name: `${name} ${organizationHonorific}`, contactLine: null };
}
