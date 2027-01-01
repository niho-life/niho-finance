export const booksJobs = ["bank-sync", "stripe-sync", "niho-app-sync"];
export function booksJob(route: string) {
  return booksJobs.includes(route);
}
