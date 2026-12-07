import { WmcError } from '@wmc/shared';
import { describe, expect, it } from 'vitest';
import { applyExactEdits, buildUnifiedDiff } from '../tools/write/patch.js';

describe('applyExactEdits', () => {
  it('支持单次精确唯一匹配替换', () => {
    const source = 'const port = 3000;\nconst host = "127.0.0.1";\n';
    const result = applyExactEdits(source, [{ oldText: '3000', newText: '17880' }]);

    expect(result.replacements).toBe(1);
    expect(result.content).toBe('const port = 17880;\nconst host = "127.0.0.1";\n');
  });

  it('按顺序执行多步编辑，后续编辑基于前一步结果继续匹配', () => {
    const source = 'function greet() {\n  return "hello";\n}\n';
    const result = applyExactEdits(source, [
      { oldText: 'return "hello";', newText: 'return "hello world";' },
      { oldText: 'hello world', newText: 'hello web-mcp' },
    ]);

    expect(result.replacements).toBe(2);
    expect(result.content).toBe('function greet() {\n  return "hello web-mcp";\n}\n');
  });

  it('开启 replaceAll 时替换所有匹配并准确统计次数', () => {
    const source = 'foo + bar + foo + baz + foo';
    const result = applyExactEdits(source, [{ oldText: 'foo', newText: 'qux', replaceAll: true }]);

    expect(result.replacements).toBe(3);
    expect(result.content).toBe('qux + bar + qux + baz + qux');
  });

  it('安全保留 newText 中的 $1、$&、$$ 等特殊字符字面量', () => {
    const singleSource = 'price = TARGET;';
    const singleResult = applyExactEdits(singleSource, [
      { oldText: 'TARGET', newText: "$1-$&-$$-$'-`$" },
    ]);
    expect(singleResult.content).toBe("price = $1-$&-$$-$'-`$;");

    const multiSource = 'x = TOKEN; y = TOKEN;';
    const multiResult = applyExactEdits(multiSource, [
      { oldText: 'TOKEN', newText: '$&$1$$', replaceAll: true },
    ]);
    expect(multiResult.replacements).toBe(2);
    expect(multiResult.content).toBe('x = $&$1$$; y = $&$1$$;');
  });

  it('未找到匹配文本时抛出 EDIT_MATCH_NOT_FOUND', () => {
    let caught: unknown;
    try {
      applyExactEdits('alpha\nbeta\n', [{ oldText: 'gamma', newText: 'delta' }]);
    } catch (err: unknown) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(WmcError);
    expect((caught as WmcError).code).toBe('EDIT_MATCH_NOT_FOUND');
  });

  it('存在多处匹配且未开启 replaceAll 时抛出 EDIT_MATCH_AMBIGUOUS', () => {
    let caught: unknown;
    try {
      applyExactEdits('dup\nmid\ndup\n', [{ oldText: 'dup', newText: 'unique' }]);
    } catch (err: unknown) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(WmcError);
    expect((caught as WmcError).code).toBe('EDIT_MATCH_AMBIGUOUS');
  });

  it('edits 为空或 oldText 为空时抛出 INVALID_ARGUMENT', () => {
    expect(() => applyExactEdits('abc', [])).toThrowError(WmcError);

    let caught: unknown;
    try {
      applyExactEdits('abc', [{ oldText: '', newText: 'x' }]);
    } catch (err: unknown) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(WmcError);
    expect((caught as WmcError).code).toBe('INVALID_ARGUMENT');
  });
});

describe('buildUnifiedDiff', () => {
  it('内容完全一致时返回空字符串', () => {
    expect(buildUnifiedDiff('src/app.ts', 'const a = 1;\n', 'const a = 1;\n')).toBe('');
  });

  it('新建文件（纯新增行）生成标准 unified diff 块', () => {
    const diff = buildUnifiedDiff('src/new.ts', '', 'line 1\nline 2\n');

    expect(diff).toBe(
      ['--- a/src/new.ts', '+++ b/src/new.ts', '@@ -0,0 +1,2 @@', '+line 1', '+line 2'].join('\n'),
    );
  });

  it('删除全部内容（纯删除行）生成标准 unified diff 块', () => {
    const diff = buildUnifiedDiff('src\\old.ts', 'alpha\nbeta\n', '');

    expect(diff).toBe(
      ['--- a/src/old.ts', '+++ b/src/old.ts', '@@ -1,2 +0,0 @@', '-alpha', '-beta'].join('\n'),
    );
  });

  it('局部修改生成带上下文行的 hunk 并支持多段分离 hunk', () => {
    const before = [
      'line1',
      'line2',
      'line3',
      'line4',
      'line5',
      'line6',
      'line7',
      'line8',
      'line9',
      'line10',
    ].join('\n');
    const after = [
      'line1',
      'line2-updated',
      'line3',
      'line4',
      'line5',
      'line6',
      'line7',
      'line8',
      'line9-updated',
      'line10',
    ].join('\n');

    const diff = buildUnifiedDiff('src/multi.ts', before, after, 1);

    expect(diff).toContain('--- a/src/multi.ts');
    expect(diff).toContain('+++ b/src/multi.ts');
    expect(diff).toContain('@@ -1,3 +1,3 @@\n line1\n-line2\n+line2-updated\n line3');
    expect(diff).toContain('@@ -8,3 +8,3 @@\n line8\n-line9\n+line9-updated\n line10');
  });
});
