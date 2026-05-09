import React from "react";
import { Box, Text, useInput } from "ink";

interface InputAreaProps {
  value: string;
  onChange: (value: string) => void;
  isRunning: boolean;
  onSubmit: () => void;
}

export function InputArea({ value, onChange, isRunning, onSubmit }: InputAreaProps) {
  useInput((input, key) => {
    if (isRunning) return;

    if (key.return) {
      onSubmit();
    } else if (key.backspace) {
      onChange(value.slice(0, -1));
    } else if (key.ctrl && input === "u") {
      onChange("");
    } else if (input && !key.ctrl && !key.meta) {
      onChange(value + input);
    }
  });

  return (
    <Box marginTop={1} paddingX={1}>
      <Text bold color={isRunning ? "gray" : "green"}>
        {">"}{" "}
      </Text>
      {isRunning ? (
        <Text dimColor>waiting for response...</Text>
      ) : (
        <>
          <Text>{value}</Text>
          <Text color="green">▍</Text>
        </>
      )}
    </Box>
  );
}
