if (process.env.OTEL_EXPORTER_OTLP_ENDPOINT) {
  const { NodeSDK } = require('@opentelemetry/sdk-node');
  const { getNodeAutoInstrumentations } = require('@opentelemetry/auto-instrumentations-node');
  const { OTLPTraceExporter } = require('@opentelemetry/exporter-trace-otlp-http');
  const sdk = new NodeSDK({
    serviceName: 'devlog',
    traceExporter: new OTLPTraceExporter(),
    instrumentations: [
      getNodeAutoInstrumentations({
        '@opentelemetry/instrumentation-fs': { enabled: false },
        '@opentelemetry/instrumentation-http': {
          ignoreIncomingRequestHook: (req) => req.url.includes('?'),
        },
        // Repository paths are private. OAuth callbacks with query strings are excluded above.
        '@opentelemetry/instrumentation-undici': {
          ignoreRequestHook: req => ['https://github.com', 'https://api.github.com'].includes(String(req.origin)),
        },
        '@opentelemetry/instrumentation-mongodb': { enhancedDatabaseReporting: false },
        '@opentelemetry/instrumentation-mongoose': { enabled: false },
        '@opentelemetry/instrumentation-ioredis': { enabled: false },
      }),
    ],
  });
  sdk.start();
  module.exports = sdk;
}
