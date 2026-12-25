import type { LiveSettings } from '../core/settings';
import type { Token, TokenRef } from '../core/types';
import { isValidSolanaAddress } from './keypair';
import type { JupiterQuote } from './jupiter';

/** SOL kept aside for network fees, priority fees and token-account rent. */
export const FEE_RESERVE_SOL = 0.01;

/** Checks every real-money order against the user's limits before anything is signed. Returns a reason, or undefined. */
export function checkLiveBuy(a: {
  token: Token;
  amountSOL: number;
  settings: LiveSettings;
  hasWallet: boolean;
  walletSOL: number;
  spentTodaySOL: number;
  byBot: boolean;
}): string | undefined {
  const s = a.settings;
  if (!s.isEnabled) return 'Le trading réel est désactivé. Activez-le dans Réglages › Wallet.';
  if (!s.riskAcknowledged) return "Acceptez d'abord l'avertissement sur les risques.";
  if (a.byBot && !s.allowBot) return "Le bot n'est pas autorisé à trader en réel. Activez-le dans Réglages › Wallet.";
  if (!a.hasWallet) return "Importez d'abord un wallet.";
  if (a.token.source !== 'dexscreener')
    return "Seuls les tokens du flux live DexScreener peuvent être tradés en réel. Les tokens simulés n'existent pas on-chain.";
  if (!isValidSolanaAddress(a.token.address)) return "Cette adresse n'est pas un mint Solana valide.";
  if (!(Number.isFinite(a.amountSOL) && a.amountSOL > 0)) return 'Entrez un montant supérieur à zéro.';
  if (a.amountSOL > s.maxTradeSOL + 1e-12) return `Au-dessus de votre plafond par trade (${s.maxTradeSOL.toFixed(3)} SOL).`;
  const remaining = Math.max(0, s.maxDailySpendSOL - a.spentTodaySOL);
  if (a.amountSOL > remaining + 1e-12) return `Au-dessus de votre plafond journalier : ${remaining.toFixed(3)} SOL restants aujourd'hui.`;
  const required = a.amountSOL + FEE_RESERVE_SOL;
  if (a.walletSOL + 1e-12 < required)
    return `Le wallet a ${a.walletSOL.toFixed(4)} SOL ; ${required.toFixed(4)} SOL nécessaires avec la réserve pour les frais.`;
  return undefined;
}

export function checkLiveSell(a: { token: TokenRef; settings: LiveSettings; hasWallet: boolean; walletSOL: number }): string | undefined {
  if (!a.settings.isEnabled) return 'Le trading réel est désactivé. Activez-le dans Réglages › Wallet.';
  if (!a.settings.riskAcknowledged) return "Acceptez d'abord l'avertissement sur les risques.";
  if (!a.hasWallet) return "Importez d'abord un wallet.";
  if (!isValidSolanaAddress(a.token.address)) return "Cette adresse n'est pas un mint Solana valide.";
  if (a.walletSOL < 0.001) return `Le wallet a ${a.walletSOL.toFixed(4)} SOL ; 0.001 SOL nécessaire pour les frais réseau.`;
  return undefined;
}

/** The quote really pays this much per token. Far above the price the decision was made on, the move is already over. */
export function checkDrift(q: JupiterQuote, decimals: number, decidedPriceSOL: number, s: LiveSettings): string | undefined {
  const paid = Number(q.inAmount) / 1e9 / (Number(q.outAmount) / 10 ** decimals);
  const over = (paid / decidedPriceSOL - 1) * 100;
  return over > s.slippageBps / 100 + s.maxPriceImpactPercent ? `Le prix réel est ${over.toFixed(0)} % au-dessus de celui de la décision : achat refusé.` : undefined;
}

export function checkQuote(q: JupiterQuote, s: LiveSettings): string | undefined {
  return q.priceImpactPercent > s.maxPriceImpactPercent
    ? `Impact prix de ${q.priceImpactPercent.toFixed(2)} % au-dessus de votre limite de ${s.maxPriceImpactPercent.toFixed(2)} %.`
    : undefined;
}
