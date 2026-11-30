#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { buildOpenfattureApp } from './build-app.js';

// Production deploys go through `npm run deploy:prod`, which supplies infra/deploy/prod.context.json.
const app = new App();
buildOpenfattureApp(app, { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION ?? 'eu-south-1' });
