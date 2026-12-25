export async function GET() {
  const fingerprints = (process.env.VELORA_ANDROID_SHA256 || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  return Response.json([
    {
      relation: ['delegate_permission/common.handle_all_urls'],
      target: {
        namespace: 'android_app',
        package_name: 'com.jdnifas.velora',
        sha256_cert_fingerprints: fingerprints,
      },
    },
  ]);
}
