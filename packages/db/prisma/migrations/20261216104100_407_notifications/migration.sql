ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'user_invited';
ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'onboarding_requested';
ALTER TYPE "notification_kind" ADD VALUE IF NOT EXISTS 'onboarding_returned';
