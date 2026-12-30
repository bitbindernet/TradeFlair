-- Apply explicitly to a test database first. This staging table is not read
-- by the current PRAW worker, so delivery cannot change production trade counts.
CREATE TABLE IF NOT EXISTS devvit_comment_inbox (
    comment_id VARCHAR(45) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
    trade_thread_id INT NOT NULL,
    event_type ENUM('CommentCreate','CommentUpdate','CommentDelete') NOT NULL,
    observed_at DATETIME(3) NOT NULL,
    payload JSON NOT NULL,
    received_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    PRIMARY KEY (comment_id),
    KEY ix_devvit_inbox_thread (trade_thread_id),
    CONSTRAINT fk_devvit_inbox_thread FOREIGN KEY (trade_thread_id) REFERENCES tradethreads(id)
) ENGINE=InnoDB;
