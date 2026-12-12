// Shapes of the JSON that Facebook, Instagram, X and TikTok send to their players,
// reduced to the fields PMT reads. Used by unit tests and the end-to-end mock site.

export const efg = (obj) => Buffer.from(JSON.stringify(obj)).toString('base64url');

/** A Meta CDN track URL as the players request it (before bytestart/byteend are added). */
export function metaUrl({ host = 'video.fhan5-1.fna.fbcdn.net', file, tag, asset, client = 'fb' }) {
  const e = efg({ vencode_tag: tag, video_id: null, oil_urlgen_app_id: 1, client_name: client, xpv_asset_id: asset, duration_s: 6, urlgen_source: 'www' });
  return `https://${host}/o1/v/t2/f2/m69/${file}.mp4?strext=1&_nc_cat=1&_nc_sid=5e9851&efg=${e}&_nc_ht=${host}&_nc_ohc=x&oh=00_AYabc&oe=6760A1B2`;
}

export function fbMpd({ v1080, v720, audio, portrait = false }) {
  const esc = (u) => u.replace(/&/g, '&amp;');
  const dims = (w, h) => (portrait ? `width="${h}" height="${w}"` : `width="${w}" height="${h}"`);
  return `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" minBufferTime="PT1.500S" type="static" mediaPresentationDuration="PT6.0S" profiles="urn:mpeg:dash:profile:isoff-on-demand:2011">
<Period duration="PT6.0S">
<AdaptationSet segmentAlignment="true" maxWidth="1920" maxHeight="1080" par="16:9" lang="und" subsegmentAlignment="true" subsegmentStartsWithSAP="1">
<Representation id="1080v" mimeType="video/mp4" codecs="avc1.640028" ${dims(1920, 1080)} bandwidth="2400000" FBQualityClass="hd" FBQualityLabel="1080p">
<BaseURL>${esc(v1080)}</BaseURL>
<SegmentBase indexRangeExact="true" indexRange="818-881" FBFirstSegmentRange="882-150000"><Initialization range="0-817"/></SegmentBase>
</Representation>
<Representation id="720v" mimeType="video/mp4" codecs="avc1.64001f" ${dims(1280, 720)} bandwidth="1200000" FBQualityClass="hd" FBQualityLabel="720p">
<BaseURL>${esc(v720)}</BaseURL>
<SegmentBase indexRangeExact="true" indexRange="818-881"><Initialization range="0-817"/></SegmentBase>
</Representation>
</AdaptationSet>
<AdaptationSet segmentAlignment="true" lang="und" subsegmentAlignment="true" subsegmentStartsWithSAP="1">
<Representation id="audio" mimeType="audio/mp4" codecs="mp4a.40.5" audioSamplingRate="44100" bandwidth="64000">
<AudioChannelConfiguration schemeIdUri="urn:mpeg:dash:23003:3:audio_channel_configuration:2011" value="2"/>
<BaseURL>${esc(audio)}</BaseURL>
<SegmentBase indexRangeExact="true" indexRange="760-823"><Initialization range="0-759"/></SegmentBase>
</Representation>
</AdaptationSet>
</Period>
</MPD>`;
}

/** Facebook story bucket as two GraphQL lines (streamed @defer response). */
export function fbStoryGraphql({ videoId = '1122334455', asset = '998877', host } = {}) {
  const v1080 = metaUrl({ host, file: 'fb1080', tag: 'dash_h264-basic-gen2_1080p', asset });
  const v720 = metaUrl({ host, file: 'fb720', tag: 'dash_h264-basic-gen2_720p', asset });
  const audio = metaUrl({ host, file: 'fbaudio', tag: 'dash_ln_heaac_vbr3_audio', asset });
  const hd = metaUrl({ host, file: 'fbprog720', tag: 'progressive_h264-basic-gen2_720p', asset });
  const sd = metaUrl({ host, file: 'fbprog360', tag: 'progressive_h264-basic-gen2_360p', asset });
  const line1 = {
    data: {
      bucket: {
        id: 'bucket1',
        story_bucket_owner: { __typename: 'User', id: '42', name: 'Lan Nguyen' },
        unified_stories: {
          edges: [
            {
              node: {
                id: 'story1',
                attachments: [
                  {
                    media: {
                      __typename: 'Video',
                      id: videoId,
                      playable_duration_in_ms: 6000,
                      preferred_thumbnail: { image: { uri: 'https://scontent.fhan5-1.fna.fbcdn.net/v/t15/thumb.jpg?oh=1' } },
                      browser_native_hd_url: hd,
                      browser_native_sd_url: sd,
                      videoDeliveryLegacyFields: { browser_native_hd_url: hd, browser_native_sd_url: sd },
                    },
                  },
                ],
              },
            },
          ],
        },
      },
    },
    extensions: { is_final: false },
  };
  const line2 = {
    label: 'StoriesViewer_video$defer',
    path: ['data', 'bucket', 'unified_stories', 'edges', 0, 'node', 'attachments', 0, 'media'],
    data: { id: videoId, dash_manifests: [{ manifest_xml: fbMpd({ v1080, v720, audio }) }] },
  };
  return { text: `${JSON.stringify(line1)}\r\n${JSON.stringify(line2)}\r\n`, urls: { v1080, v720, audio, hd, sd } };
}

/** Instagram story tray item (reels_media). */
export function igStoryJson({ host = 'scontent-hkg4-1.cdninstagram.com', asset = '5566' } = {}) {
  const prog = metaUrl({ host, file: 'igprog', tag: 'xpv_progressive.INSTAGRAM.STORY.C3.720.dash_baseline_1_v1', asset, client: 'ig' });
  const v1080 = metaUrl({ host, file: 'ig1080', tag: 'dash_baseline_1080_v1', asset, client: 'ig' });
  const audio = metaUrl({ host, file: 'igaudio', tag: 'dash_ln_heaac_vbr3_audio', asset, client: 'ig' });
  const mpd = fbMpd({ v1080, v720: v1080.replace('ig1080', 'ig720').replace('1080_v1', '720_v1'), audio, portrait: true });
  return {
    obj: {
      reels_media: [
        {
          id: '777',
          user: { pk: '777', username: 'minh.travel' },
          items: [
            {
              pk: '3300000000000000001',
              id: '3300000000000000001_777',
              media_type: 2,
              video_duration: 6.0,
              original_width: 1080,
              original_height: 1920,
              image_versions2: { candidates: [{ width: 1080, height: 1920, url: `https://${host}/v/t51/igthumb.jpg?oh=2` }] },
              video_versions: [
                { type: 101, width: 720, height: 1280, url: prog, id: '1v' },
                { type: 102, width: 480, height: 854, url: prog.replace('igprog', 'igprog480'), id: '2v' },
              ],
              video_dash_manifest: mpd,
            },
          ],
        },
      ],
      status: 'ok',
    },
    urls: { prog, v1080, audio },
  };
}

export function xTweetJson() {
  return {
    data: {
      threaded_conversation_with_injections_v2: {
        instructions: [
          {
            entries: [
              {
                entryId: 'tweet-1',
                content: {
                  itemContent: {
                    tweet_results: {
                      result: {
                        rest_id: '1800000000000000000',
                        core: { user_results: { result: { legacy: { screen_name: 'pmt_test' } } } },
                        legacy: {
                          full_text: 'Clip hay https://t.co/x',
                          extended_entities: {
                            media: [
                              {
                                id_str: '1800000000000000001',
                                media_url_https: 'https://pbs.twimg.com/ext_tw_video_thumb/1/pu/img/a.jpg',
                                original_info: { width: 1920, height: 1080 },
                                video_info: {
                                  duration_millis: 12000,
                                  variants: [
                                    { content_type: 'application/x-mpegURL', url: 'https://video.twimg.com/ext_tw_video/1/pu/pl/a.m3u8?tag=12' },
                                    { bitrate: 256000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/480x270/a.mp4?tag=12' },
                                    { bitrate: 2176000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1280x720/b.mp4?tag=12' },
                                    { bitrate: 10368000, content_type: 'video/mp4', url: 'https://video.twimg.com/ext_tw_video/1/pu/vid/avc1/1920x1080/c.mp4?tag=12' },
                                  ],
                                },
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                },
              },
            ],
          },
        ],
      },
    },
  };
}

export function tiktokHtmlData() {
  return {
    __DEFAULT_SCOPE__: {
      'webapp.video-detail': {
        itemInfo: {
          itemStruct: {
            id: '7400000000000000001',
            desc: 'Món ngon #food',
            author: { uniqueId: 'bepnha', nickname: 'Bếp Nhà' },
            video: {
              id: '7400000000000000001',
              width: 1080,
              height: 1920,
              duration: 15,
              cover: 'https://p16-sign.tiktokcdn.com/obj/cover.jpeg',
              playAddr: 'https://v16-webapp-prime.tiktok.com/video/tos/alisg/abc/?a=1988&br=1200&mime_type=video_mp4',
              downloadAddr: 'https://v16-webapp-prime.tiktok.com/video/tos/alisg/watermarked/?a=1988',
              bitrateInfo: [
                { Bitrate: 2400000, CodecType: 'h264', PlayAddr: { Width: 1080, Height: 1920, DataSize: 4500000, UrlList: ['https://v16-webapp-prime.tiktok.com/video/tos/alisg/hd1080/?a=1988'] } },
                { Bitrate: 900000, CodecType: 'h265_hvc1', PlayAddr: { Width: 720, Height: 1280, UrlList: ['https://v19-webapp-prime.tiktok.com/video/tos/alisg/hevc720/?a=1988'] } },
              ],
            },
          },
        },
      },
    },
  };
}
