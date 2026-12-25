export const GITHUB_REPO_URL = 'https://github.com/0Risotto/twatch'
export const GITHUB_RELEASES_URL = `${GITHUB_REPO_URL}/releases`
export const LATEST_RELEASE_API_URL = `https://api.github.com/repos/0Risotto/twatch/releases/latest`

export function releaseTagUrl(version: string): string {
  return `${GITHUB_RELEASES_URL}/tag/v${version}`
}
