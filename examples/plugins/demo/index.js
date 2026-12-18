const items = [
  {
    id: "demo-movie",
    type: "movie",
    title: "Demo Movie",
    year: 2026,
    description: "A synthetic movie used to test catalog search, details, and releases.",
    genres: ["Demo", "Adventure"],
    externalIds: { demo: "movie-1" },
    artwork: {},
    authors: [],
    artists: [],
    episodes: [],
    tracks: [],
    metadata: {}
  },
  {
    id: "demo-series",
    type: "series",
    title: "Demo Series",
    year: 2025,
    description: "A synthetic series with two episodes.",
    genres: ["Demo"],
    externalIds: { demo: "series-1" },
    artwork: {},
    authors: [],
    artists: [],
    episodes: [
      { id: "demo-series:1:1", title: "The First Episode", season: 1, episode: 1 },
      { id: "demo-series:1:2", title: "The Second Episode", season: 1, episode: 2 }
    ],
    tracks: [],
    metadata: {}
  },
  {
    id: "demo-anime",
    type: "anime",
    title: "Demo Anime",
    year: 2024,
    description: "A synthetic anime entry.",
    genres: ["Demo"],
    externalIds: { demo: "anime-1" },
    artwork: {},
    authors: [],
    artists: [],
    episodes: [
      { id: "demo-anime:1:1", title: "Pilot", season: 1, episode: 1 }
    ],
    tracks: [],
    metadata: {}
  },
  {
    id: "demo-book",
    type: "book",
    title: "Demo Book",
    year: 2023,
    description: "A synthetic book entry.",
    genres: ["Demo"],
    externalIds: { isbn: "0000000000000" },
    artwork: {},
    authors: ["Example Author"],
    artists: [],
    episodes: [],
    tracks: [],
    isbn: "0000000000000",
    metadata: {}
  },
  {
    id: "demo-album",
    type: "music",
    title: "Demo Album",
    year: 2022,
    description: "A synthetic album entry.",
    genres: ["Demo"],
    externalIds: { demo: "album-1" },
    artwork: {},
    authors: [],
    artists: ["Example Artist"],
    episodes: [],
    tracks: [
      { id: "demo-album:1", title: "First Track", trackNumber: 1, durationMs: 180000 }
    ],
    album: "Demo Album",
    metadata: {}
  }
];

export default class DemoCatalog {
  async search(ctx, request) {
    const query = request.query.toLowerCase();
    const types = new Set(request.types ?? []);
    const matches = items.filter(item => {
      const typeMatches = types.size === 0 || types.has(item.type);
      const text = [item.title, item.description, ...(item.authors ?? []), ...(item.artists ?? [])]
        .join(" ")
        .toLowerCase();
      return typeMatches && text.includes(query);
    });
    return { items: matches, nextPage: null };
  }

  async catalog(ctx, request) {
    return { items, nextPage: null };
  }

  async meta(ctx, request) {
    return { item: items.find(item => item.id === request.id) ?? null };
  }

  async releases(ctx, request) {
    if (request.type === "movie") {
      return {
        releases: [
          {
            id: "demo-movie-release",
            itemId: request.id,
            episodeId: null,
            title: "Demo Movie · 1080p",
            source: "torrent",
            quality: "1080p",
            size: 123456789,
            seeders: 12,
            leechers: 2,
            magnet:
              "magnet:?xt=urn:btih:0000000000000000000000000000000000000000&dn=Demo%20Movie",
            fileIndex: 0,
            filename: "Demo.Movie.2026.1080p.mkv"
          }
        ]
      };
    }
    if (request.type === "series" || request.type === "anime") {
      return {
        releases: [
          {
            id: "demo-episode-release",
            itemId: request.id,
            episodeId: request.episodeId ?? null,
            title: "Demo Episode · 1080p",
            source: "torrent",
            quality: "1080p",
            size: 54321098,
            seeders: 8,
            leechers: 1,
            magnet:
              "magnet:?xt=urn:btih:0000000000000000000000000000000000000000&dn=Demo%20Episode",
            fileIndex: 0,
            filename: "Demo.S01E01.1080p.mkv"
          }
        ]
      };
    }
    return {
      releases: [
        {
          id: "demo-file-release",
          itemId: request.id,
          episodeId: null,
          title: "Demo file",
          source: "http",
          quality: null,
          size: 1048576,
          seeders: null,
          leechers: null,
          url: "http://127.0.0.1:9/demo-file"
        }
      ]
    };
  }
}
