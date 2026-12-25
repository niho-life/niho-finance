/**
 * @niho-finance/reader — reads receipts and invoices into proposals (20-reader): the provider,
 * the answer's schema and normalization, the validation layer and the costs. No database; the db
 * package stores what this returns.
 */
export {
  assertReadable,
  isReadableMime,
  isMailReadableMime,
  MAIL_READABLE_MIMES,
  EVIDENCE_MAIL_MIME,
  MAIL_READING_MAX_BYTES,
  MAIL_READING_MAX_FILES,
  MAX_IMAGE_BYTES,
  READABLE_MIMES,
  READER_ERROR_CODES,
  READER_ERROR_MESSAGES,
  ReaderError,
  type ProviderInput,
  type ProviderResult,
  type ProviderUsage,
  type ReadableMime,
  type ReaderErrorCode,
  type ReaderProvider,
} from "./provider";
export {
  DESCRIPTION_MAX_LENGTH,
  DOCUMENT_TYPE_GUESSES,
  EXPENSE_CATEGORIES,
  fromStoredReading,
  inclusiveAmountOf,
  ISSUER_NAME_MAX_LENGTH,
  MAIL_ATTACHMENT_CONFIDENCES,
  MAIL_ATTACHMENT_TYPES,
  MAIL_READING_JSON_SCHEMA,
  parseMailReading,
  parseReading,
  READING_JSON_SCHEMA,
  READING_RATE_PERCENTS,
  toStoredReading,
  type DocumentTypeGuess,
  type ExpenseCategory,
  type MailAttachmentConfidence,
  type MailAttachmentReading,
  type MailAttachmentType,
  type MailReading,
  type MailTransactionReading,
  type Reading,
  type ReadingRate,
  type ReadingRatePercent,
  type StoredReading,
  type StoredReadingRate,
} from "./reading";
export {
  createAnthropicReader,
  READER_MAX_TOKENS,
  READER_SYSTEM_PROMPT,
  READER_TIMEOUT_MS,
} from "./anthropic";
export {
  createRecordedReader,
  loadRecordingFile,
  parseRecordingFile,
  type RecordedResponse,
  type RecordingFile,
} from "./recorded";
export {
  createReader,
  DEFAULT_READER_MODEL,
  defaultRecordingsPath,
  isReaderModel,
  READER_MODELS,
  readerConfig,
  type ReaderConfig,
  type ReaderModel,
} from "./config";
export {
  costNanoUsd,
  ESTIMATED_TOKENS_PER_DOCUMENT,
  estimatedCostPerDocumentNanoUsd,
  formatUsd,
  READER_PRICES,
  readingCostNanoUsd,
  type TokenPrice,
} from "./pricing";
export {
  READING_ISSUE_CODES,
  READING_TAX_TOLERANCE,
  READING_TOTAL_LIMIT,
  isBlockingReadingIssue,
  validateReading,
  type ReadingIssue,
  type ReadingIssueCode,
  type ReadingIssueField,
  type ReadingRegistry,
  type ReadingValidationContext,
} from "./validate";
export {
  estimatePurchaseTaxCategory,
  isOverseasIssuer,
  type EstimatedPurchaseTaxCategory,
  type RegistrationStatusAtDate,
} from "./tax-estimate";
export {
  compareWithExpected,
  normalizeIssuerName,
  hasLegalEntityForm,
  sameRates,
  type ReadingComparison,
} from "./match";
export * from "./document-split";
