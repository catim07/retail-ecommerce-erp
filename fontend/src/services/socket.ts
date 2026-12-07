import { io, Socket } from 'socket.io-client';

const getSocketUrl = () => {
  const host = import.meta.env.VITE_API_HOST || '';
  if (!host) return 'http://127.0.0.1:3001';

  let cleanHost = host.replace('/api', '').trim();
  if (cleanHost.includes('localhost')) {
    cleanHost = cleanHost.replace('localhost', '127.0.0.1');
  }
  return cleanHost;
};

const getActiveToken = (): string => {
  if (typeof window === 'undefined') return '';
  return (
    localStorage.getItem('lottemart_token') ||
    localStorage.getItem('accessToken') ||
    localStorage.getItem('admin_token') ||
    ''
  );
};

const SOCKET_URL = getSocketUrl();

export const socket: Socket = io(SOCKET_URL, {
  autoConnect: Boolean(getActiveToken()),
  withCredentials: true,
  transports: ['websocket', 'polling'],
  auth: (cb) => {
    cb({ token: getActiveToken() });
  },
});

export const reconnectAuthenticatedSocket = () => {
  const token = getActiveToken();
  if (!token) {
    if (socket.connected) socket.disconnect();
    return;
  }
  if (socket.connected) {
    socket.disconnect();
  }
  socket.connect();
};
