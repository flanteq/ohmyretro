export type BoardClient = {
  id: string;
  name: string;
  avatarUrl: string | null;
  boardId: string;
  role: string;
  sockets: Set<string>;
  status: 'online' | 'idle';
  disconnectTimer?: NodeJS.Timeout;
  disconnectSession?: string;
};
