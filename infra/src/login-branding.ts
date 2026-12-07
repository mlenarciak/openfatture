import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { aws_cognito as cognito } from 'aws-cdk-lib';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/**
 * The managed login v2 style of `WebClientV2` (plan §4.7, PR-15): the app's violet primary colour
 * (apps/web/src/styles/tokens.css `--primary`, `--primary-foreground`), the logo of apps/web/public/favicon.svg on the
 * form and as the favicon, light mode. Every other setting keeps Cognito's default: Cognito merges a partial settings
 * document with its defaults (the keys and values follow the AWS::Cognito::ManagedLoginBranding reference example).
 */
const PRIMARY = '7008e7ff', PRIMARY_DARK = '5d0ec0ff', ON_PRIMARY = 'f5f3ffff';
export const LOGIN_BRANDING_SETTINGS = {
  categories: { global: { colorSchemeMode: 'LIGHT' } },
  components: {
    form: { logo: { enabled: true, formInclusion: 'IN', location: 'CENTER', position: 'TOP' } },
    favicon: { enabledTypes: ['SVG'] },
    primaryButton: {
      lightMode: {
        defaults: { backgroundColor: PRIMARY, textColor: ON_PRIMARY },
        hover: { backgroundColor: PRIMARY_DARK, textColor: ON_PRIMARY },
        active: { backgroundColor: PRIMARY_DARK, textColor: ON_PRIMARY },
      },
    },
  },
} as const;

export function loginBrandingAssets(webPublic = path.join(root, 'apps/web/public')): cognito.CfnManagedLoginBranding.AssetTypeProperty[] {
  const logo = readFileSync(path.join(webPublic, 'favicon.svg')).toString('base64');
  return ['FORM_LOGO', 'FAVICON_SVG'].map(category => ({ category, colorMode: 'LIGHT', extension: 'SVG', bytes: logo }));
}
