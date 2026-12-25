/** Connect modal stylesheet and DOM helpers. */

import type { Wallet } from '../contracts.ts';

export const MODAL_STYLE = `
.oc-overlay{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:20px;background:var(--oc-overlay);backdrop-filter:blur(var(--oc-blur-overlay));font-family:var(--oc-font-body);color:var(--oc-modal-text)}
.oc-modal{--oc-width:420px;width:min(var(--oc-width),100%);max-height:min(760px,calc(100vh - 40px));display:flex;flex-direction:column;overflow:hidden;background:var(--oc-modal-background);border:1px solid var(--oc-modal-border);border-radius:var(--oc-radius-modal);box-shadow:var(--oc-shadow-modal);outline:none}
.oc-modal[data-size="wide"]{--oc-width:720px}
.oc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:20px 20px 14px;border-bottom:1px solid var(--oc-modal-border)}
.oc-brand{display:flex;align-items:center;gap:12px;min-width:0}
.oc-app-icon{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none;overflow:hidden;background:var(--oc-accent);color:var(--oc-accent-foreground);font-weight:850}
.oc-app-icon img{width:100%;height:100%;object-fit:cover}
.oc-title{margin:0;font-size:18px;line-height:1.2;letter-spacing:-.025em}
.oc-subtitle{margin:3px 0 0;color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.45}
.oc-head-actions{display:flex;align-items:center;gap:2px;flex:none}
.oc-config-button{appearance:none;border:0;background:transparent;color:var(--oc-modal-text-secondary);font-size:17px;cursor:pointer;padding:6px 8px;border-radius:8px}
.oc-close{appearance:none;border:0;background:transparent;color:var(--oc-modal-text-secondary);font-size:23px;line-height:1;cursor:pointer;padding:5px 8px;border-radius:8px}
.oc-config-button:hover,.oc-close:hover{background:var(--oc-option-hover);color:var(--oc-modal-text)}
.oc-body{padding:16px 20px 20px;overflow:auto}
.oc-group{margin:6px 0 0;color:var(--oc-modal-text-secondary);font-size:11px;font-weight:800;letter-spacing:.09em;text-transform:uppercase}
.oc-list{display:grid;gap:8px;margin-top:10px}
.oc-list[data-layout="grid"]{grid-template-columns:repeat(2,minmax(0,1fr))}
.oc-wallet{display:grid;grid-template-columns:42px minmax(0,1fr) 16px;align-items:center;gap:11px;width:100%;text-align:left;appearance:none;border:1px solid var(--oc-option-border);background:var(--oc-option-background);color:var(--oc-modal-text);border-radius:var(--oc-radius-option);padding:12px;cursor:pointer;box-shadow:var(--oc-shadow-option);transition:border-color .15s,background .15s,transform .15s}
.oc-wallet:hover{border-color:var(--oc-accent);background:var(--oc-option-hover);transform:translateY(-1px)}
.oc-wallet:disabled{opacity:.48;cursor:not-allowed}
.oc-wallet:disabled:hover{border-color:var(--oc-option-border);background:var(--oc-option-background);transform:none}
.oc-icon{width:42px;height:42px;border-radius:12px;display:grid;place-items:center;color:#fff;font-weight:850;font-size:14px;flex:none;overflow:hidden}
.oc-icon img{width:100%;height:100%;object-fit:cover}
.oc-wallet-copy{min-width:0}
.oc-wallet-name{display:block;font-weight:750;font-size:14px;line-height:1.25}
.oc-wallet-desc{display:block;color:var(--oc-modal-text-secondary);font-size:11px;line-height:1.35;margin-top:2px}
.oc-chevron{color:var(--oc-modal-text-secondary);font-size:18px;text-align:center}
.oc-footer{margin:0 20px 16px;padding-top:12px;border-top:1px solid var(--oc-modal-border);color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.45}
.oc-footer a{color:var(--oc-accent);text-decoration:none;font-weight:700}
.oc-footer a:hover{text-decoration:underline}
.oc-flow-head{display:flex;align-items:center;gap:10px;margin-bottom:14px}
.oc-flow-copy{min-width:0}
.oc-flow-name{display:block;font-weight:750;font-size:14px}
.oc-flow-sub{display:block;color:var(--oc-modal-text-secondary);font-size:12px;margin-top:1px}
.oc-status{display:flex;align-items:center;gap:8px;min-height:22px;margin:12px 0 0;color:var(--oc-modal-text-secondary);font-size:13px;line-height:1.4;white-space:pre-wrap}
.oc-status[data-error="true"]{color:var(--oc-error)}
.oc-spinner{width:14px;height:14px;border:2px solid var(--oc-option-border);border-top-color:var(--oc-accent);border-radius:50%;animation:oc-spin .8s linear infinite;flex:none}
@keyframes oc-spin{to{transform:rotate(360deg)}}
.oc-qr-frame{display:grid;place-items:center;padding:12px;border:1px solid var(--oc-option-border);border-radius:var(--oc-radius-qr);background:var(--oc-option-background)}
.oc-qr{display:block;width:min(230px,100%);height:auto;border-radius:calc(var(--oc-radius-qr) - 4px);background:#fff}
.oc-uri{width:100%;box-sizing:border-box;min-height:72px;resize:vertical;border:1px solid var(--oc-option-border);border-radius:10px;background:var(--oc-option-background);color:var(--oc-modal-text);padding:10px;font:12px/1.5 var(--oc-font-mono);margin-top:10px}
.oc-actions{display:flex;gap:8px;margin-top:10px}
.oc-button{appearance:none;border:1px solid var(--oc-option-border);border-radius:var(--oc-radius-button);background:var(--oc-button-background);color:var(--oc-button-text);padding:10px 14px;font:inherit;font-weight:750;cursor:pointer;box-shadow:var(--oc-shadow-button);transition:border-color .15s,transform .15s}
.oc-button:hover:not(:disabled){border-color:var(--oc-accent);transform:translateY(-1px)}
.oc-button.secondary{background:transparent;color:var(--oc-modal-text);box-shadow:none}
.oc-button:disabled{opacity:.5;cursor:not-allowed}
.oc-expiry{margin:8px 0 0;text-align:center;color:var(--oc-modal-text-secondary);font-size:12px;font-variant-numeric:tabular-nums}
.oc-copy{flex:1}
.oc-file{display:block;margin-top:10px;color:var(--oc-modal-text-secondary);font-size:12px}
.oc-config-list{display:grid;gap:8px;margin-top:12px}
.oc-config-row{display:grid;grid-template-columns:1fr 1.4fr;gap:12px;padding:9px 0;border-bottom:1px solid var(--oc-option-border);font-size:12px}
.oc-config-row span:first-child{color:var(--oc-modal-text-secondary)}
.oc-config-row span:last-child{text-align:right;word-break:break-all}
.oc-connected{display:grid;place-items:center;text-align:center;gap:8px;padding:18px 4px 8px}
.oc-check{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--oc-success) 16%,transparent);color:var(--oc-success);font-size:22px;font-weight:850}
.oc-connected strong{font-size:16px}
.oc-connected span{color:var(--oc-modal-text-secondary);font-size:12px}
@media(max-width:620px){.oc-list[data-layout="grid"]{grid-template-columns:1fr}.oc-overlay{padding:10px}.oc-modal{max-height:calc(100vh - 20px)}}
`;

export function element<K extends keyof HTMLElementTagNameMap>(
  tag: K, className?: string, text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

export function initial(wallet: Wallet): string {
  return wallet.name.trim().slice(0, 1).toUpperCase() || 'W';
}

