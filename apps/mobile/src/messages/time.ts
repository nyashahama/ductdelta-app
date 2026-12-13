export const timeText = {
  justNow: 'Just now',
  yesterday: 'Yesterday',
  minutesAgo: (count: number) => `${count} min ago`,
  hoursAgo: (count: number) => `${count} h ago`,
  shortSeconds: (count: number) => `${count}s`,
  shortMinutes: (count: number) => `${count} min`,
} as const;
