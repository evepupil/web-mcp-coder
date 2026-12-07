import type { Command } from 'commander';
import type { PublicAuthResponse } from '../client/index.js';
import { formatKeyValue, printJsonOrText } from '../formatters/output.js';
import { connectDaemon, isJsonOutput } from './context.js';

function renderAuthSummary(data: PublicAuthResponse, rotated = false): string {
  const { publicAuth, endpoints } = data;
  const entries: [string, string][] = [];

  if (rotated) {
    entries.push(['操作', '已轮换公网密钥并吊销全部旧 OAuth 令牌']);
  }

  entries.push(
    ['强制鉴权', publicAuth.requireAuth ? '开启' : '关闭'],
    ['OAuth 2.1', publicAuth.oauthEnabled ? '开启' : '关闭'],
    ['OAuth 访问口令', publicAuth.oauthPasscode || '-'],
    ['Bearer 令牌', publicAuth.bearerToken || '-'],
    ['URL 密钥', publicAuth.urlSecret || '-'],
  );

  if (endpoints !== undefined) {
    entries.push(
      ['远程 MCP 地址', endpoints.mcpUrl ?? '-'],
      ['密钥直连地址', endpoints.secretMcpUrl ?? '-'],
      ['OAuth 元数据', endpoints.oauthMetadataUrl ?? '-'],
    );
  }

  return formatKeyValue(entries);
}

export function registerAuthCommand(program: Command): void {
  const auth = program.command('auth').description('查看与轮换公网 MCP 接入凭证');

  auth
    .command('show')
    .description('查看当前公网接入鉴权凭证与端点')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const data = await client.getAuth();

      printJsonOrText(data, asJson, () => renderAuthSummary(data));
    });

  auth
    .command('rotate')
    .description('轮换公网 URL 密钥、Bearer 令牌与 OAuth 口令，并吊销旧 OAuth 令牌')
    .action(async (_options: unknown, command: Command) => {
      const asJson = isJsonOutput(command);
      const { client } = await connectDaemon();
      const data = await client.rotateAuth();

      printJsonOrText(data, asJson, () => renderAuthSummary(data, true));
    });
}
