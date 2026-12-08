/**
 * IPC Zod schemas for input/output validation at the main process boundary.
 *
 * Every ipcMain.handle handler should validate its input with the corresponding
 * schema before processing, and return output that conforms to the output schema.
 *
 * Pattern:
 *   import { CoworkSessionStartSchema } from '@shared/ipc/schemas';
 *   const input = CoworkSessionStartSchema.input.parse(rawInput);
 */

import { z } from 'zod';

import { CoworkExecutionMode, CoworkPermissionMode, CoworkSessionMode } from '../cowork/constants';
import { hasCoworkSubmissionContent } from '../cowork/submissionContent';

// ─── Helpers ────────────────────────────────────────────────────────────────

/** Standard error envelope. */
const IpcError = z.object({ success: z.literal(false), error: z.string().optional() });

/** Generic IPC result — { success: true, ...data } | { success: false, error? } */
const IpcResult = <T extends z.ZodRawShape>(data: T) =>
  z.union([z.object({ success: z.literal(true), ...data }), IpcError]);

// ─── Store ──────────────────────────────────────────────────────────────────

// ─── Skills ─────────────────────────────────────────────────────────────────

// ─── MCP ────────────────────────────────────────────────────────────────────

// ─── Window ─────────────────────────────────────────────────────────────────

// ─── Cowork Session ─────────────────────────────────────────────────────────

// path is intentionally absent. Zod strips it, so the main process copies the
// bytes into userData/cowork-images. Keeping a temp or workspace path makes
// the thumbnail and later model turns point at a file that gets cleaned up.
const ImageAttachmentSchema = z.object({
  name: z.string(),
  mimeType: z.string(),
  base64Data: z.string(),
});
const FileAttachmentSchema = z.object({
  name: z.string(),
  path: z.string(),
  extension: z.string(),
  isImage: z.boolean().optional(),
});

export const CoworkSessionStartSchema = {
  input: z
    .object({
      prompt: z.string(),
      cwd: z.string().optional(),
      systemPrompt: z.string().optional(),
      title: z.string().optional(),
      mode: z.enum([CoworkSessionMode.Work, CoworkSessionMode.Chat]).optional(),
      goalMode: z.boolean().optional(),
      activeSkillIds: z.array(z.string()).optional(),
      workspaceId: z.string().optional(),
      agentId: z.string().optional(),
      expertIds: z.array(z.string().min(1)).max(1).optional(),
      modelOverride: z.string().optional(),
      permissionMode: z.enum([CoworkPermissionMode.Ask, CoworkPermissionMode.AllowAll]).optional(),
      imageAttachments: z.array(ImageAttachmentSchema).optional(),
      fileAttachments: z.array(FileAttachmentSchema).optional(),
    })
    .refine(hasCoworkSubmissionContent, { message: 'Prompt is required.', path: ['prompt'] }),
  output: IpcResult({
    session: z
      .object({
        id: z.string(),
        title: z.string(),
        status: z.string(),
        createdAt: z.number(),
        updatedAt: z.number(),
      })
      .passthrough(),
    engineStatus: z.object({}).passthrough().optional(),
  }),
};

export const CoworkSessionContinueSchema = {
  input: z
    .object({
      sessionId: z.string().min(1),
      replaceMessageId: z.string().min(1).max(128).optional(),
      prompt: z.string(),
      systemPrompt: z.string().optional(),
      activeSkillIds: z.array(z.string()).optional(),
      goalMode: z.boolean().optional(),
      expertIds: z.array(z.string().min(1)).max(1).optional(),
      permissionMode: z.enum([CoworkPermissionMode.Ask, CoworkPermissionMode.AllowAll]).optional(),
      imageAttachments: z.array(ImageAttachmentSchema).optional(),
      fileAttachments: z.array(FileAttachmentSchema).optional(),
    })
    .refine(hasCoworkSubmissionContent, { message: 'Prompt is required.', path: ['prompt'] }),
  output: IpcResult({ engineStatus: z.object({}).passthrough().optional() }),
};

export const CoworkSessionUpdateModelSchema = {
  input: z.object({ sessionId: z.string().min(1), modelOverride: z.string() }),
  output: IpcResult({ session: z.object({}).passthrough().nullable().optional() }),
};

// ─── Cowork Permission ──────────────────────────────────────────────────────

// ─── Cowork Config ──────────────────────────────────────────────────────────

export const CoworkConfigSetSchema = {
  input: z.object({
    workingDirectory: z.string().optional(),
    executionMode: z.enum(CoworkExecutionMode).optional(),
    embeddingEnabled: z.boolean().optional(),
    embeddingProvider: z.string().optional(),
    embeddingModel: z.string().optional(),
    embeddingLocalModelPath: z.string().optional(),
    embeddingVectorWeight: z.number().optional(),
    embeddingRemoteBaseUrl: z.string().optional(),
    embeddingRemoteApiKey: z.string().optional(),
    codemodeEnabled: z.boolean().optional(),
  }),
  output: IpcResult({}),
};

// ─── Dialog ─────────────────────────────────────────────────────────────────

// ─── Shell ──────────────────────────────────────────────────────────────────

// ─── Auth ───────────────────────────────────────────────────────────────────

// ─── App ────────────────────────────────────────────────────────────────────

// ─── Log ────────────────────────────────────────────────────────────────────

// ─── IM ─────────────────────────────────────────────────────────────────────

// ─── IM Instance ────────────────────────────────────────────────────────────

// ─── Feishu Install ─────────────────────────────────────────────────────────

// ─── DingTalk Install ───────────────────────────────────────────────────────

// ─── Cowork Stream Events (main → renderer push) ────────────────────────────

// ─── Agent Engine ──────────────────────────────────────────────────────────

// ─── App Config ─────────────────────────────────────────────────────────────

// ─── Network ────────────────────────────────────────────────────────────────
