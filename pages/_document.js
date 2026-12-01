import Document, { Html, Head, Main, NextScript } from "next/document";

const MCJS_PREFIX = "https://chimpstatic.com/mcjs-connected/js/users/";

/**
 * SoloSwim Connected Site script (public). Env can override at build/SSR time.
 * Kept as a default so SSG HTML still includes <head> mcjs when Docker only
 * injects MAILCHIMP_CONNECTED_SITE_URL at container runtime.
 */
const DEFAULT_MCJS_URL =
  "https://chimpstatic.com/mcjs-connected/js/users/63ea87cdd35e1ae237ddc5af6/01317e798757427ccec49ccb7.js";

function resolveMcjsUrl() {
  const fromEnv = String(
    process.env.MAILCHIMP_CONNECTED_SITE_URL ||
      process.env.NEXT_PUBLIC_MAILCHIMP_CONNECTED_SITE_URL ||
      ""
  ).trim();
  const url = fromEnv || DEFAULT_MCJS_URL;
  return url.startsWith(MCJS_PREFIX) ? url : "";
}

class MyDocument extends Document {
  static async getInitialProps(ctx) {
    const initialProps = await Document.getInitialProps(ctx);
    return {
      ...initialProps,
      mailchimpConnectedSiteUrl: resolveMcjsUrl(),
    };
  }

  render() {
    const { mailchimpConnectedSiteUrl } = this.props;

    return (
      <Html lang="nl">
        <Head>
          {mailchimpConnectedSiteUrl ? (
            <script
              id="mcjs"
              dangerouslySetInnerHTML={{
                __html: `!function(c,h,i,m,p){m=c.createElement(h),p=c.getElementsByTagName(h)[0],m.async=1,m.src=i,p.parentNode.insertBefore(m,p)}(document,"script","${mailchimpConnectedSiteUrl}");`,
              }}
            />
          ) : null}
        </Head>
        <body>
          <Main />
          <NextScript />
        </body>
      </Html>
    );
  }
}

export default MyDocument;
