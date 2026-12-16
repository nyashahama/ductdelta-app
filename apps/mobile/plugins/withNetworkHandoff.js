const { withMainApplication } = require('expo/config-plugins');

// Android can keep an idle HTTP/2 socket from a network that no longer
// carries traffic. Check the default network before OkHttp picks a socket.
// Keep RN's normal client builder, TLS settings and cookie container.
const setup = `    // DuctDelta: discard idle connections after a network change.
    val connectivity = getSystemService(android.net.ConnectivityManager::class.java)
    com.facebook.react.modules.network.OkHttpClientProvider.setOkHttpClientFactory {
      val pool = okhttp3.ConnectionPool()
      val handoff = Any()
      var previous: android.net.Network? = null
      com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder(applicationContext)
        .connectionPool(pool)
        .addInterceptor { chain ->
          synchronized(handoff) {
            val current = connectivity?.activeNetwork
            if (current != previous) pool.evictAll()
            previous = current
          }
          chain.proceed(chain.request())
        }
        .build()
    }`;

module.exports = function withNetworkHandoff(config) {
  return withMainApplication(config, android => {
    const app = android.modResults;
    const start = /^    super\.onCreate\(\)[ \t]*$/m;
    const otherFactory = /\bsetOkHttpClientFactory\s*[({]/.test(app.contents.replace(setup, ''));
    if (app.language !== 'kt' || !start.test(app.contents) || otherFactory) {
      throw new Error('Review Android network handoff support for this MainApplication before building.');
    }
    if (app.contents.includes(setup)) return android;
    app.contents = app.contents.replace(start, line => line + '\n' + setup);
    return android;
  });
};
