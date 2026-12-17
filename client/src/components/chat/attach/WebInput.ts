/** Настоящий <input type="file"> на web под маской RN-компонента (как в старом AttachmentMenu). */
import type React from 'react';

export const WebInput = 'input' as unknown as React.FC<
  React.DetailedHTMLProps<React.InputHTMLAttributes<HTMLInputElement>, HTMLInputElement> & {
    ref?: React.Ref<HTMLInputElement>;
  }
>;
