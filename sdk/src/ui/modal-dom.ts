/** Connect modal stylesheet and DOM helpers. */

import type { Wallet } from '../contracts.ts';

export const MODAL_STYLE = `
.oc-overlay,.oc-overlay *{box-sizing:border-box}
.oc-overlay{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:20px;background:var(--oc-overlay);backdrop-filter:blur(var(--oc-blur-overlay));-webkit-backdrop-filter:blur(var(--oc-blur-overlay));font-family:var(--oc-font-body);color:var(--oc-modal-text)}
.oc-modal{--oc-width:440px;width:min(var(--oc-width),100%);max-height:min(780px,calc(100dvh - 40px));display:flex;flex-direction:column;overflow:hidden;background:var(--oc-modal-background);border:1px solid var(--oc-modal-border);border-radius:var(--oc-radius-modal);box-shadow:var(--oc-shadow-modal);outline:none}
.oc-modal[data-size="wide"]{--oc-width:760px}
.oc-head{display:flex;align-items:flex-start;justify-content:space-between;gap:16px;padding:18px 20px 14px;border-bottom:1px solid var(--oc-modal-border);flex:none}
.oc-brand{display:flex;align-items:center;gap:12px;min-width:0}
.oc-app-icon{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;flex:none;overflow:hidden;background:var(--oc-accent);color:var(--oc-accent-foreground);font-weight:850}
.oc-app-icon img{width:100%;height:100%;object-fit:cover}
.oc-wallet-copy{min-width:0}
.oc-title{margin:0;font-size:18px;line-height:1.2;letter-spacing:-.025em}
.oc-subtitle{margin:3px 0 0;color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.45}
.oc-head-actions{display:flex;align-items:center;gap:4px;flex:none}
.oc-config-button{appearance:none;border:1px solid transparent;background:transparent;color:var(--oc-modal-text-secondary);font:inherit;font-size:12px;font-weight:650;cursor:pointer;padding:6px 9px;border-radius:8px;white-space:nowrap}
.oc-close{appearance:none;border:1px solid transparent;background:transparent;color:var(--oc-modal-text-secondary);font-size:22px;line-height:1;cursor:pointer;padding:4px 8px;border-radius:8px}
.oc-config-button:hover,.oc-close:hover{background:var(--oc-option-hover);color:var(--oc-modal-text);border-color:var(--oc-option-border)}
.oc-config-button:disabled{opacity:.4;cursor:default}
.oc-body{padding:16px 20px 18px;overflow:auto;min-height:0;overscroll-behavior:contain}
.oc-group{margin:2px 0 0;color:var(--oc-modal-text-secondary);font-size:10px;font-weight:800;letter-spacing:.09em;text-transform:uppercase}
.oc-list{display:grid;gap:8px;margin-top:10px}
.oc-list[data-layout="grid"]{grid-template-columns:repeat(2,minmax(0,1fr))}
.oc-wallet{display:grid;grid-template-columns:40px minmax(0,1fr) 16px;align-items:center;gap:11px;width:100%;min-width:0;text-align:left;appearance:none;border:1px solid var(--oc-option-border);background:var(--oc-option-background);color:var(--oc-modal-text);border-radius:var(--oc-radius-option);padding:12px;cursor:pointer;box-shadow:var(--oc-shadow-option);transition:border-color .15s,background .15s,transform .15s}
.oc-wallet:hover:not(:disabled){border-color:var(--oc-accent);background:var(--oc-option-hover);transform:translateY(-1px)}
.oc-wallet:disabled{opacity:.48;cursor:not-allowed}
.oc-wallet:disabled:hover{border-color:var(--oc-option-border);background:var(--oc-option-background);transform:none}
.oc-icon{width:40px;height:40px;border-radius:12px;display:grid;place-items:center;color:#fff;font-weight:850;font-size:14px;flex:none;overflow:hidden}
.oc-icon img{width:100%;height:100%;object-fit:cover}
.oc-wallet-copy{min-width:0}
.oc-wallet-name{display:block;font-weight:750;font-size:14px;line-height:1.25}
.oc-wallet-desc{display:block;color:var(--oc-modal-text-secondary);font-size:11px;line-height:1.4;margin-top:2px;overflow-wrap:anywhere}
.oc-chevron{color:var(--oc-modal-text-secondary);font-size:18px;text-align:center}
.oc-footer{margin:0 20px 16px;padding-top:12px;border-top:1px solid var(--oc-modal-border);color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.45;flex:none}
.oc-footer a{color:var(--oc-accent);text-decoration:none;font-weight:700}
.oc-footer a:hover{text-decoration:underline}
.oc-flow-head{display:flex;align-items:center;gap:10px;margin-bottom:14px;min-width:0}
.oc-flow-head .oc-config-button{padding:6px 9px;font-size:16px;flex:none}
.oc-flow-copy{min-width:0}
.oc-flow-name{display:block;font-weight:750;font-size:14px;line-height:1.25}
.oc-flow-sub{display:block;color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.4;margin-top:1px}
.oc-status{display:flex;align-items:flex-start;gap:8px;min-height:22px;margin:12px 0 0;color:var(--oc-modal-text-secondary);font-size:12.5px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere}
.oc-status[data-error="true"]{color:var(--oc-error)}
.oc-spinner{width:14px;height:14px;margin-top:2px;border:2px solid var(--oc-option-border);border-top-color:var(--oc-accent);border-radius:50%;animation:oc-spin .8s linear infinite;flex:none}
@keyframes oc-spin{to{transform:rotate(360deg)}}
.oc-qr-frame{display:grid;place-items:center;padding:12px;border:1px solid var(--oc-option-border);border-radius:var(--oc-radius-qr);background:var(--oc-option-background)}
.oc-qr{display:block;width:min(220px,68vw);height:auto;border-radius:calc(var(--oc-radius-qr) - 4px);background:#fff}
.oc-uri{width:100%;box-sizing:border-box;min-height:74px;max-height:120px;resize:vertical;border:1px solid var(--oc-option-border);border-radius:10px;background:var(--oc-option-background);color:var(--oc-modal-text);padding:10px;font:11.5px/1.5 var(--oc-font-mono);margin-top:10px;overflow-wrap:anywhere}
.oc-actions{display:flex;gap:8px;margin-top:10px}
.oc-button{appearance:none;border:1px solid var(--oc-option-border);border-radius:var(--oc-radius-button);background:var(--oc-button-background);color:var(--oc-button-text);padding:10px 14px;font:inherit;font-weight:750;cursor:pointer;box-shadow:var(--oc-shadow-button);transition:border-color .15s,transform .15s;min-height:40px}
.oc-button:hover:not(:disabled){border-color:var(--oc-accent);transform:translateY(-1px)}
.oc-button.secondary{background:transparent;color:var(--oc-modal-text);box-shadow:none}
.oc-button:disabled{opacity:.5;cursor:not-allowed}
.oc-expiry{margin:8px 0 0;text-align:center;color:var(--oc-modal-text-secondary);font-size:12px;font-variant-numeric:tabular-nums}
.oc-copy{flex:1}
.oc-file{display:block;margin-top:10px;color:var(--oc-modal-text-secondary);font-size:12px}
.oc-config-list{display:grid;gap:0;margin-top:12px;border:1px solid var(--oc-option-border);border-radius:10px;background:var(--oc-option-background);overflow:hidden}
.oc-config-row{display:grid;grid-template-columns:minmax(110px,.38fr) minmax(0,1fr);gap:12px;padding:9px 11px;border-bottom:1px solid var(--oc-option-border);font-size:11.5px;line-height:1.45}
.oc-config-row:last-child{border-bottom:0}
.oc-config-row span:first-child{color:var(--oc-modal-text-secondary);font-weight:650}
.oc-config-row span:last-child{text-align:right;word-break:break-word;overflow-wrap:anywhere;font-family:var(--oc-font-mono);font-size:10.5px}
.oc-inline-details{margin-top:14px;border:1px solid var(--oc-option-border);border-radius:10px;background:var(--oc-option-background);overflow:hidden}
.oc-inline-details summary{cursor:pointer;padding:9px 11px;color:var(--oc-modal-text-secondary);font-size:11px;font-weight:700;letter-spacing:.04em;text-transform:uppercase}
.oc-inline-details .oc-config-list{margin:0;border:0;border-top:1px solid var(--oc-option-border);border-radius:0}
.oc-connected{display:grid;place-items:center;text-align:center;gap:8px;padding:18px 4px 8px}
.oc-check{width:46px;height:46px;border-radius:50%;display:grid;place-items:center;background:color-mix(in srgb,var(--oc-success) 16%,transparent);color:var(--oc-success);font-size:22px;font-weight:850}
.oc-connected strong{font-size:16px}
.oc-connected span{color:var(--oc-modal-text-secondary);font-size:12px}
.oc-button:focus-visible,.oc-config-button:focus-visible,.oc-close:focus-visible,.oc-wallet:focus-visible,.oc-uri:focus-visible{outline:2px solid var(--oc-accent);outline-offset:2px}
@media(max-width:700px){.oc-list[data-layout="grid"]{grid-template-columns:1fr}}
@media(max-width:620px){
.oc-overlay{padding:8px;place-items:end center}
.oc-modal{--oc-width:100%;width:100%;max-height:calc(100dvh - 16px);border-radius:18px 18px 12px 12px}
.oc-head{padding:16px 16px 12px}
.oc-body{padding:14px 16px 16px}
.oc-footer{margin:0 16px 14px}
.oc-app-icon{width:36px;height:36px;border-radius:10px}
.oc-title{font-size:17px}
.oc-config-row{grid-template-columns:1fr;gap:2px}
.oc-config-row span:last-child{text-align:left}
.oc-flow-head{flex-wrap:wrap}
.oc-actions .oc-button{width:100%}
.oc-qr{width:min(200px,62vw)}
}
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

