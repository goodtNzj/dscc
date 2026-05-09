import React from "react";
import { Box, Text } from "ink";
import { MessageItem, type ConversationEntry } from "./message.js";

interface MessageListProps {
  entries: ConversationEntry[];
}

export function MessageList({ entries }: MessageListProps) {
  return (
    <Box flexDirection="column" flexGrow={1} overflowY="hidden">
      {entries.map((entry) => (
        <MessageItem key={entry.id} entry={entry} />
      ))}
    </Box>
  );
}
