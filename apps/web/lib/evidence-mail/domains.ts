/** Display only parsed host names. Message content never becomes a request destination. */
export function evidenceMailDomains(from: string, text: string, html: string) {
  const sender = from.slice(from.lastIndexOf("@") + 1);
  const hostOf = (url: string) => {
    try {
      const parsed = new URL(url);
      return ["http:", "https:"].includes(parsed.protocol)
        ? parsed.hostname.toLowerCase().replace(/\.$/, "")
        : null;
    } catch {
      return null;
    }
  };
  const domains = new Set<string>();
  const source = `${text}\n${html}`;
  for (const match of source.matchAll(/https?:\/\/[^\s<>"'「」]+/giu)) {
    const host = hostOf(match[0].replace(/[)\],.;、。]+$/gu, ""));
    if (host) domains.add(host);
    if (domains.size >= 20) break;
  }
  return {
    senderDomain: sender && /^[^/:@?#[\]\s]+$/u.test(sender) ? hostOf(`https://${sender}`) : null,
    linkDomains: [...domains],
  };
}
