import { webhooksJob } from "@/lib/jobs/webhooks";
import type { JobContext } from "@/lib/jobs/run";

export const externalApi = {
  async runHandler(route: string, context: JobContext) {
    return route === "webhooks" ? webhooksJob(context) : undefined;
  },
};
