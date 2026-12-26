/** Connect modal stylesheet and DOM helpers. */

import type { Wallet } from '../contracts.ts';

export const MODAL_STYLE = `
.oc-overlay,.oc-overlay *{box-sizing:border-box}
.oc-overlay{position:fixed;inset:0;z-index:2147483000;display:grid;place-items:center;padding:20px;background:var(--oc-overlay);backdrop-filter:blur(var(--oc-blur-overlay));-webkit-backdrop-filter:blur(var(--oc-blur-overlay));font-family:var(--oc-font-body);color:var(--oc-modal-text)}
.oc-modal{--oc-width:460px;width:min(var(--oc-width),100%);max-height:min(780px,calc(100dvh - 40px));display:flex;flex-direction:column;overflow:hidden;background:var(--oc-modal-background);border:1px solid var(--oc-modal-border);border-radius:var(--oc-radius-modal);box-shadow:var(--oc-shadow-modal);outline:none}
.oc-modal[data-size="wide"]{--oc-width:720px}
.oc-head{display:flex;align-items:center;justify-content:space-between;gap:16px;padding:18px 22px 16px;border-bottom:1px solid var(--oc-modal-border);flex:none}
.oc-brand{display:flex;align-items:center;gap:12px;min-width:0}
.oc-app-icon{width:38px;height:38px;border-radius:10px;display:grid;place-items:center;flex:none;overflow:hidden;background:var(--oc-accent);color:var(--oc-accent-foreground);font-weight:800}
.oc-app-icon img{width:100%;height:100%;object-fit:cover}
.oc-wallet-copy{min-width:0}
.oc-title{margin:0;font-size:17px;font-weight:700;line-height:1.2;letter-spacing:-.02em}
.oc-subtitle{margin:3px 0 0;color:var(--oc-modal-text-secondary);font-size:12.5px;line-height:1.4}
.oc-head-actions{display:flex;align-items:center;gap:6px;flex:none}
.oc-config-button{appearance:none;border:1px solid var(--oc-option-border);background:var(--oc-option-background);color:var(--oc-modal-text-secondary);font:600 11.5px/1 var(--oc-font-body);cursor:pointer;padding:7px 10px;border-radius:999px;white-space:nowrap;transition:border-color .14s,background .14s,color .14s}
.oc-close{appearance:none;border:1px solid transparent;background:transparent;color:var(--oc-modal-text-secondary);font-size:21px;line-height:1;cursor:pointer;width:32px;height:32px;display:grid;place-items:center;border-radius:999px;transition:border-color .14s,background .14s,color .14s}
.oc-config-button:hover,.oc-close:hover{background:var(--oc-option-hover);color:var(--oc-modal-text);border-color:var(--oc-accent)}
.oc-config-button:active,.oc-close:active{transform:translateY(1px)}
.oc-config-button:disabled{opacity:.4;cursor:not-allowed}
.oc-body{padding:18px 22px 20px;overflow:auto;min-height:0;overscroll-behavior:contain}
.oc-badges{display:flex;flex-wrap:wrap;gap:6px;margin:0 0 14px}
.oc-badge{display:inline-flex;align-items:center;padding:4px 9px;border:1px solid var(--oc-option-border);border-radius:999px;background:var(--oc-option-background);color:var(--oc-modal-text-secondary);font:600 10.5px/1.2 var(--oc-font-mono);letter-spacing:.02em}
.oc-toggles{display:grid;gap:8px;margin:0 0 16px}
.oc-toggle-row{display:flex;align-items:center;justify-content:space-between;gap:14px;padding:11px 13px;border:1px solid var(--oc-option-border);border-radius:var(--oc-radius-option);background:var(--oc-option-background);cursor:pointer;transition:border-color .14s,background .14s}
.oc-toggle-row:hover{border-color:var(--oc-accent);background:var(--oc-option-hover)}
.oc-toggle-copy{min-width:0;display:grid;gap:2px}
.oc-toggle-label{font-size:12.5px;font-weight:700;color:var(--oc-modal-text);line-height:1.25}
.oc-toggle-desc{font-size:11.5px;color:var(--oc-modal-text-secondary);line-height:1.35}
.oc-switch{appearance:none;position:relative;width:38px;height:22px;flex:none;border:1px solid var(--oc-option-border);border-radius:999px;background:var(--oc-modal-border);cursor:pointer;transition:background .15s,border-color .15s}
.oc-switch::after{content:"";position:absolute;top:2px;left:2px;width:16px;height:16px;border-radius:50%;background:var(--oc-modal-background);box-shadow:0 1px 2px rgba(0,0,0,.22);transition:transform .15s}
.oc-switch:checked{background:var(--oc-accent);border-color:var(--oc-accent)}
.oc-switch:checked::after{transform:translateX(16px);background:var(--oc-accent-foreground)}
.oc-switch:focus-visible{outline:2px solid var(--oc-accent);outline-offset:2px}
.oc-group{margin:4px 0 0;color:var(--oc-modal-text-secondary);font:700 10px/1.3 var(--oc-font-mono);letter-spacing:.09em;text-transform:uppercase}
.oc-list{display:grid;gap:9px;margin-top:10px}
.oc-list[data-layout="grid"]{grid-template-columns:repeat(2,minmax(0,1fr))}
.oc-wallet{display:grid;grid-template-columns:38px minmax(0,1fr) 16px;align-items:center;gap:12px;width:100%;min-width:0;text-align:left;appearance:none;border:1px solid var(--oc-option-border);background:var(--oc-option-background);color:var(--oc-modal-text);border-radius:var(--oc-radius-option);padding:13px 14px;cursor:pointer;box-shadow:var(--oc-shadow-option);transition:border-color .14s,background .14s,transform .14s}
.oc-wallet:hover:not(:disabled){border-color:var(--oc-accent);background:var(--oc-option-hover);transform:translateY(-1px)}
.oc-wallet:active:not(:disabled){transform:translateY(0)}
.oc-wallet:disabled{opacity:.48;cursor:not-allowed}
.oc-wallet:disabled:hover{border-color:var(--oc-option-border);background:var(--oc-option-background);transform:none}
.oc-icon{width:38px;height:38px;border-radius:10px;display:grid;place-items:center;color:#fff;font-weight:800;font-size:14px;flex:none;overflow:hidden}
.oc-icon img{width:100%;height:100%;object-fit:cover}
.oc-wallet-name{display:block;font-weight:700;font-size:14px;line-height:1.25}
.oc-wallet-desc{display:block;color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.4;margin-top:2px;overflow-wrap:anywhere}
.oc-chevron{color:var(--oc-modal-text-secondary);font-size:18px;text-align:center;transition:transform .14s,color .14s}
.oc-wallet:hover:not(:disabled) .oc-chevron{color:var(--oc-accent);transform:translateX(2px)}
.oc-footer{margin:0 22px 16px;padding-top:12px;border-top:1px solid var(--oc-modal-border);color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.45;flex:none}
.oc-footer a{color:var(--oc-accent);text-decoration:none;font-weight:700}
.oc-footer a:hover{text-decoration:underline}
.oc-flow-head{display:flex;align-items:center;gap:10px;margin-bottom:16px;min-width:0}
.oc-flow-head .oc-config-button{padding:6px 10px;font-size:14px;flex:none}
.oc-flow-copy{min-width:0}
.oc-flow-name{display:block;font-weight:700;font-size:14.5px;line-height:1.25}
.oc-flow-sub{display:block;color:var(--oc-modal-text-secondary);font-size:12px;line-height:1.4;margin-top:2px}
.oc-status{display:flex;align-items:flex-start;gap:8px;min-height:22px;margin:12px 0 0;color:var(--oc-modal-text-secondary);font-size:12.5px;line-height:1.45;white-space:pre-wrap;overflow-wrap:anywhere}
.oc-status[data-error="true"]{color:var(--oc-error)}
.oc-spinner{width:14px;height:14px;margin-top:2px;border:2px solid var(--oc-option-border);border-top-color:var(--oc-accent);border-radius:50%;animation:oc-spin .8s linear infinite;flex:none}
@keyframes oc-spin{to{transform:rotate(360deg)}}
.oc-qr-frame{display:grid;place-items:center;padding:14px;border:1px solid var(--oc-option-border);border-radius:var(--oc-radius-qr);background:var(--oc-option-background)}
.oc-qr{display:block;width:min(220px,68vw);height:auto;border-radius:calc(var(--oc-radius-qr) - 4px);background:#fff}
.oc-uri{width:100%;box-sizing:border-box;min-height:76px;max-height:120px;resize:vertical;border:1px solid var(--oc-option-border);border-radius:10px;background:var(--oc-option-background);color:var(--oc-modal-text);padding:10px 12px;font:11.5px/1.5 var(--oc-font-mono);margin-top:12px;overflow-wrap:anywhere}
.oc-actions{display:flex;gap:8px;margin-top:12px}
.oc-button{appearance:none;border:1px solid var(--oc-accent);border-radius:var(--oc-radius-button);background:var(--oc-button-background);color:var(--oc-button-text);padding:10px 15px;font:600 13px/1.2 var(--oc-font-body);cursor:pointer;box-shadow:var(--oc-shadow-button);transition:opacity .14s,border-color .14s,background .14s,transform .14s;min-height:40px}
.oc-button:hover:not(:disabled){opacity:.9;transform:translateY(-1px)}
.oc-button:active:not(:disabled){transform:translateY(0)}
.oc-button.secondary{background:var(--oc-option-background);border-color:var(--oc-option-border);color:var(--oc-modal-text);box-shadow:none}
.oc-button.secondary:hover:not(:disabled){opacity:1;border-color:var(--oc-accent);background:var(--oc-option-hover)}
.oc-button:disabled{opacity:.48;cursor:not-allowed}
.oc-expiry{margin:8px 0 0;text-align:center;color:var(--oc-modal-text-secondary);font-size:12px;font-variant-numeric:tabular-nums}
.oc-copy{flex:1}
.oc-file{display:block;margin-top:10px;color:var(--oc-modal-text-secondary);font-size:12px}
.oc-config-list{display:grid;gap:0;margin-top:12px;border:1px solid var(--oc-option-border);border-radius:10px;background:var(--oc-option-background);overflow:hidden}
.oc-config-row{display:grid;grid-template-columns:minmax(110px,.38fr) minmax(0,1fr);gap:12px;padding:9px 12px;border-bottom:1px solid var(--oc-option-border);font-size:11.5px;line-height:1.45}
.oc-config-row:last-child{border-bottom:0}
.oc-config-row span:first-child{color:var(--oc-modal-text-secondary);font-weight:600}
.oc-config-row span:last-child{text-align:right;word-break:break-word;overflow-wrap:anywhere;font-family:var(--oc-font-mono);font-size:10.5px}
.oc-inline-details{margin-top:14px;border:1px solid var(--oc-option-border);border-radius:10px;background:var(--oc-option-background);overflow:hidden}
.oc-inline-details summary{cursor:pointer;padding:9px 12px;color:var(--oc-modal-text-secondary);font:700 10.5px/1.3 var(--oc-font-mono);letter-spacing:.05em;text-transform:uppercase}
.oc-inline-details summary:hover{color:var(--oc-modal-text);background:var(--oc-option-hover)}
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
.oc-title{font-size:16px}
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

