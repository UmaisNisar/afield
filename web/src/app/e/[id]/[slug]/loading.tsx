import styles from "@/components/detail/Detail.module.css";

/** Skeleton with the detail page's geometry: 3:2 media, title, then the When block. No spinner. */
export default function EventLoading() {
  return (
    <main className={styles.screen} aria-busy="true" aria-label="Loading event">
      <div className={styles.hero}>
        <div className={styles.media} />
      </div>
      <div className={`column ${styles.body}`} aria-hidden="true">
        <div className={styles.header}>
          <span className={styles.skeletonBar} style={{ width: "30%" }} />
          <span className={styles.skeletonTitle} />
        </div>
        <div className={styles.section}>
          <span className={styles.skeletonBar} style={{ width: "20%" }} />
          <span className={styles.skeletonBar} style={{ width: "70%" }} />
          <span className={styles.skeletonBar} style={{ width: "60%" }} />
        </div>
        <div className={styles.section}>
          <span className={styles.skeletonBar} style={{ width: "20%" }} />
          <span className={styles.skeletonBar} style={{ width: "50%" }} />
        </div>
      </div>
    </main>
  );
}
