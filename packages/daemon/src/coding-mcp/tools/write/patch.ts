import { WmcError } from '@wmc/shared';

export { buildUnifiedDiff } from './diff.js';

export interface TextEdit {
  readonly oldText: string;
  readonly newText: string;
  readonly replaceAll?: boolean | undefined;
}

export interface ApplyEditsResult {
  readonly content: string;
  readonly replacements: number;
}

function countOccurrences(haystack: string, needle: string): number {
  let count = 0;
  let offset = 0;

  while (offset <= haystack.length) {
    const found = haystack.indexOf(needle, offset);
    if (found === -1) {
      break;
    }
    count += 1;
    offset = found + needle.length;
  }

  return count;
}

/**
 * 顺序执行精确文本替换：校验非空与唯一性，避免 String.replace 中 $ 占位符误解释。
 */
export function applyExactEdits(original: string, edits: readonly TextEdit[]): ApplyEditsResult {
  if (edits.length === 0) {
    throw new WmcError('INVALID_ARGUMENT', 'edits 不能为空数组');
  }

  let current = original;
  let totalReplacements = 0;

  for (let index = 0; index < edits.length; index += 1) {
    const edit = edits[index];
    if (edit === undefined) {
      continue;
    }

    if (edit.oldText.length === 0) {
      throw new WmcError('INVALID_ARGUMENT', `第 ${index + 1} 项编辑的 oldText 不能为空`);
    }

    const occurrences = countOccurrences(current, edit.oldText);
    if (occurrences === 0) {
      throw new WmcError('EDIT_MATCH_NOT_FOUND', `第 ${index + 1} 项编辑未找到精确匹配文本`, {
        details: { editIndex: index },
      });
    }

    if (occurrences > 1 && edit.replaceAll !== true) {
      throw new WmcError(
        'EDIT_MATCH_AMBIGUOUS',
        `第 ${index + 1} 项编辑匹配到 ${occurrences} 处，请提供更多上下文或开启 replaceAll`,
        { details: { editIndex: index, occurrences } },
      );
    }

    if (edit.replaceAll === true) {
      current = current.split(edit.oldText).join(edit.newText);
      totalReplacements += occurrences;
    } else {
      const matchPos = current.indexOf(edit.oldText);
      current =
        current.slice(0, matchPos) + edit.newText + current.slice(matchPos + edit.oldText.length);
      totalReplacements += 1;
    }
  }

  return {
    content: current,
    replacements: totalReplacements,
  };
}
