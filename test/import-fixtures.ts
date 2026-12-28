// Small export files for the import tests, in each source's own layout, with made-up content.

export const OLD_ORIGIN = "https://oldsite.example";

export const WXR = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:wp="http://wordpress.org/export/1.2/">
<channel>
  <title>Old site</title>
  <link>${OLD_ORIGIN}</link>
  <wp:wxr_version>1.2</wp:wxr_version>
  <wp:base_blog_url>${OLD_ORIGIN}</wp:base_blog_url>
  <wp:author><wp:author_login><![CDATA[alex]]></wp:author_login><wp:author_display_name><![CDATA[Alex Writer]]></wp:author_display_name></wp:author>
  <wp:category><wp:term_id>7</wp:term_id><wp:category_nicename>travel</wp:category_nicename><wp:cat_name><![CDATA[Travel]]></wp:cat_name></wp:category>
  <wp:tag><wp:term_id>8</wp:term_id><wp:tag_slug>tea</wp:tag_slug><wp:tag_name><![CDATA[Tea]]></wp:tag_name></wp:tag>
  <wp:tag><wp:term_id>9</wp:term_id><wp:tag_slug>unused</wp:tag_slug><wp:tag_name><![CDATA[Unused]]></wp:tag_name></wp:tag>
  <item>
    <title>Notes on slow mornings</title>
    <link>${OLD_ORIGIN}/2024/03/18/notes-on-slow-mornings/</link>
    <dc:creator><![CDATA[alex]]></dc:creator>
    <content:encoded><![CDATA[The kettle first.

Then the window. [contact-form id="3"]
<img src="${OLD_ORIGIN}/wp-content/uploads/2024/03/window.jpg" alt="Window">]]></content:encoded>
    <excerpt:encoded><![CDATA[]]></excerpt:encoded>
    <wp:post_id>212</wp:post_id>
    <wp:post_date_gmt>2024-03-18 07:30:00</wp:post_date_gmt>
    <wp:post_name><![CDATA[notes-on-slow-mornings]]></wp:post_name>
    <wp:status>publish</wp:status>
    <wp:post_type>post</wp:post_type>
    <category domain="category" nicename="travel"><![CDATA[Travel]]></category>
    <category domain="post_tag" nicename="tea"><![CDATA[Tea]]></category>
    <wp:comment><wp:comment_id>1</wp:comment_id><wp:comment_author><![CDATA[Reader One]]></wp:comment_author><wp:comment_author_email>one@example.com</wp:comment_author_email><wp:comment_date_gmt>2024-03-19 10:00:00</wp:comment_date_gmt><wp:comment_content><![CDATA[<p>Lovely.</p>]]></wp:comment_content><wp:comment_approved>1</wp:comment_approved><wp:comment_type>comment</wp:comment_type><wp:comment_parent>0</wp:comment_parent></wp:comment>
    <wp:comment><wp:comment_id>2</wp:comment_id><wp:comment_author><![CDATA[Alex Writer]]></wp:comment_author><wp:comment_author_email></wp:comment_author_email><wp:comment_date_gmt>2024-03-19 11:00:00</wp:comment_date_gmt><wp:comment_content><![CDATA[Thank you.]]></wp:comment_content><wp:comment_approved>1</wp:comment_approved><wp:comment_type>comment</wp:comment_type><wp:comment_parent>1</wp:comment_parent></wp:comment>
    <wp:comment><wp:comment_id>3</wp:comment_id><wp:comment_author><![CDATA[Spammer]]></wp:comment_author><wp:comment_date_gmt>2024-03-19 12:00:00</wp:comment_date_gmt><wp:comment_content><![CDATA[Buy now]]></wp:comment_content><wp:comment_approved>spam</wp:comment_approved><wp:comment_parent>0</wp:comment_parent></wp:comment>
  </item>
  <item>
    <title>A draft</title>
    <link>${OLD_ORIGIN}/?p=300</link>
    <dc:creator><![CDATA[alex]]></dc:creator>
    <content:encoded><![CDATA[<p>Not yet.</p>]]></content:encoded>
    <wp:post_id>300</wp:post_id>
    <wp:post_date_gmt>0000-00-00 00:00:00</wp:post_date_gmt>
    <wp:post_name><![CDATA[]]></wp:post_name>
    <wp:status>draft</wp:status>
    <wp:post_type>post</wp:post_type>
  </item>
  <item>
    <title>About</title>
    <link>${OLD_ORIGIN}/about/</link>
    <dc:creator><![CDATA[alex]]></dc:creator>
    <content:encoded><![CDATA[<p>Who writes here.</p>]]></content:encoded>
    <wp:post_id>5</wp:post_id>
    <wp:post_date_gmt>2020-01-02 09:00:00</wp:post_date_gmt>
    <wp:post_name><![CDATA[about]]></wp:post_name>
    <wp:status>publish</wp:status>
    <wp:post_type>page</wp:post_type>
  </item>
  <item>
    <title>Winter soup</title>
    <link>${OLD_ORIGIN}/recipe/winter-soup/</link>
    <wp:post_id>9</wp:post_id>
    <wp:post_date_gmt>2025-01-09 09:00:00</wp:post_date_gmt>
    <wp:status>publish</wp:status>
    <wp:post_type>recipe</wp:post_type>
  </item>
  <item>
    <title>window</title>
    <wp:post_id>10</wp:post_id>
    <wp:status>inherit</wp:status>
    <wp:post_type>attachment</wp:post_type>
    <wp:attachment_url>${OLD_ORIGIN}/wp-content/uploads/2024/03/window.jpg</wp:attachment_url>
    <wp:postmeta><wp:meta_key>_wp_attachment_metadata</wp:meta_key><wp:meta_value><![CDATA[a:2:{s:5:"width";i:800;s:8:"filesize";i:123456;}]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title></title>
    <wp:post_id>41</wp:post_id>
    <wp:menu_order>2</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[post_type]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[5]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[page]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Home</title>
    <wp:post_id>42</wp:post_id>
    <wp:menu_order>1</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[${OLD_ORIGIN}/]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Draft link</title>
    <wp:post_id>43</wp:post_id>
    <wp:menu_order>3</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[post_type]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[300]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[post]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Shop</title>
    <wp:post_id>44</wp:post_id>
    <wp:menu_order>4</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[41]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[https://elsewhere.example/shop]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Travel</title>
    <wp:post_id>45</wp:post_id>
    <wp:menu_order>5</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[taxonomy]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[7]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[category]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Old link</title>
    <wp:post_id>46</wp:post_id>
    <wp:menu_order>6</wp:menu_order>
    <wp:status>draft</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[${OLD_ORIGIN}/old/]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Privacy</title>
    <wp:post_id>47</wp:post_id>
    <wp:menu_order>1</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="footer-links"><![CDATA[footer-links]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[${OLD_ORIGIN}/privacy/]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Notes</title>
    <wp:post_id>48</wp:post_id>
    <wp:menu_order>7</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[43]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[custom]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[${OLD_ORIGIN}/notes/?view=all#latest]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title></title>
    <wp:post_id>49</wp:post_id>
    <wp:menu_order>8</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[taxonomy]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[8]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[post_tag]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Never used</title>
    <wp:post_id>50</wp:post_id>
    <wp:menu_order>9</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[taxonomy]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[9]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[post_tag]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Mugs</title>
    <wp:post_id>51</wp:post_id>
    <wp:menu_order>10</wp:menu_order>
    <wp:status>publish</wp:status>
    <wp:post_type>nav_menu_item</wp:post_type>
    <category domain="nav_menu" nicename="main"><![CDATA[main]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value><![CDATA[taxonomy]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value><![CDATA[0]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value><![CDATA[7]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_object</wp:meta_key><wp:meta_value><![CDATA[product_cat]]></wp:meta_value></wp:postmeta><wp:postmeta><wp:meta_key>_menu_item_url</wp:meta_key><wp:meta_value><![CDATA[]]></wp:meta_value></wp:postmeta>
  </item>
</channel>
</rss>`;

export const GHOST = JSON.stringify({
  db: [
    {
      meta: { version: "5.0.0" },
      data: {
        posts: [
          { id: "p1", title: "Field notes", slug: "field-notes", html: '<p>Grass.</p><img src="__GHOST_URL__/content/images/a.jpg">', type: "post", status: "published", published_at: "2023-05-01T08:00:00.000Z", created_at: "2023-04-30T08:00:00.000Z" },
          { id: "p2", title: "Colophon", slug: "colophon", html: "<p>Made slowly.</p>", type: "page", status: "draft", published_at: null, created_at: "2023-04-30T08:00:00.000Z" },
        ],
        tags: [{ id: "t1", name: "Walks", slug: "walks" }],
        posts_tags: [{ post_id: "p1", tag_id: "t1", sort_order: 0 }],
        users: [{ id: "u1", name: "Sam Example", slug: "sam" }],
        posts_authors: [{ post_id: "p1", author_id: "u1", sort_order: 0 }],
      },
    },
  ],
});

export const BLOGGER = `<?xml version="1.0" encoding="UTF-8"?>
<feed xmlns="http://www.w3.org/2005/Atom" xmlns:blogger="http://schemas.google.com/blogger/2018">
  <id>tag:blogger.com,1999:blog-1</id>
  <title>Old blog</title>
  <entry>
    <id>tag:blogger.com,1999:blog-1.post-1</id>
    <blogger:type>POST</blogger:type>
    <blogger:status>LIVE</blogger:status>
    <author><name>Robin</name></author>
    <title>Rain again</title>
    <content type="html">&lt;p&gt;It rained.&lt;/p&gt;</content>
    <blogger:filename>/2022/10/rain-again.html</blogger:filename>
    <link rel="alternate" type="text/html" href="https://oldblog.example/2022/10/rain-again.html"/>
    <category scheme="tag:blogger.com,1999:blog-1" term="Weather"/>
    <published>2022-10-03T10:00:00.000Z</published>
  </entry>
  <entry>
    <id>tag:blogger.com,1999:blog-1.post-1.comment-7</id>
    <blogger:type>COMMENT</blogger:type>
    <blogger:status>LIVE</blogger:status>
    <blogger:parent>tag:blogger.com,1999:blog-1.post-1</blogger:parent>
    <author><name>Neighbour</name></author>
    <content type="html">Here too.</content>
    <published>2022-10-04T10:00:00.000Z</published>
  </entry>
  <entry>
    <id>tag:blogger.com,1999:blog-1.post-2</id>
    <blogger:type>POST</blogger:type>
    <blogger:status>DELETED</blogger:status>
    <title>Gone</title>
    <content type="html">x</content>
  </entry>
</feed>`;

export const SUBSTACK_CSV = 'post_id,post_date,is_published,type,title,subtitle\n101.first-letter,2024-01-05T09:00:00.000Z,true,newsletter,"First letter, hello","A start"\n102.episode-one,2024-02-01T09:00:00.000Z,true,podcast,Episode one,\n';

/** A zip that only stores its files, which is enough for the readers under test. */
export function storedZip(files: Record<string, string | Uint8Array>): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(files)) {
    const nameBytes = encoder.encode(name);
    const data = typeof content === "string" ? encoder.encode(content) : content;
    const crc = crc32(data);
    const local = new Uint8Array(30 + nameBytes.length);
    const view = new DataView(local.buffer);
    view.setUint32(0, 0x04034b50, true);
    view.setUint16(4, 20, true);
    view.setUint32(14, crc, true);
    view.setUint32(18, data.length, true);
    view.setUint32(22, data.length, true);
    view.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const entry = new Uint8Array(46 + nameBytes.length);
    const entryView = new DataView(entry.buffer);
    entryView.setUint32(0, 0x02014b50, true);
    entryView.setUint16(4, 20, true);
    entryView.setUint16(6, 20, true);
    entryView.setUint32(16, crc, true);
    entryView.setUint32(20, data.length, true);
    entryView.setUint32(24, data.length, true);
    entryView.setUint16(28, nameBytes.length, true);
    entryView.setUint32(42, offset, true);
    entry.set(nameBytes, 46);
    parts.push(local, data);
    central.push(entry);
    offset += local.length + data.length;
  }
  const centralSize = central.reduce((sum, entry) => sum + entry.length, 0);
  const end = new Uint8Array(22);
  const endView = new DataView(end.buffer);
  endView.setUint32(0, 0x06054b50, true);
  endView.setUint16(8, central.length, true);
  endView.setUint16(10, central.length, true);
  endView.setUint32(12, centralSize, true);
  endView.setUint32(16, offset, true);
  const all = [...parts, ...central, end];
  const out = new Uint8Array(all.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of all) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

function crc32(data: Uint8Array): number {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = crc & 1 ? (crc >>> 1) ^ 0xedb88320 : crc >>> 1;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

/** The smallest PNG: one transparent pixel. */
export const PIXEL_PNG = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg=="), (character) => character.charCodeAt(0));
