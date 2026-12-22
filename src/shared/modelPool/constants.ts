export const ZhiyuanModelPoolHeader = {
  ConversationId: 'x-zhiyuan-conversation-id',
  Workload: 'x-zhiyuan-workload',
} as const;

export const ZhiyuanModelPoolWorkload = {
  Chat: 'chat',
  Work: 'work',
} as const;

export type ZhiyuanModelPoolWorkload =
  (typeof ZhiyuanModelPoolWorkload)[keyof typeof ZhiyuanModelPoolWorkload];
