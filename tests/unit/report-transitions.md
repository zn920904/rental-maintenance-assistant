# Transitions of the report page

## safety

- ANSWER -> safety

## safety, answered

- ANSWER -> safety
- START -> starting
- RESET -> safety

## starting

- STARTED -> chat
- STARTED (emergency) -> review, emergency
- START_FAILED -> safety
- RESET -> safety

## chat

- TYPE -> chat
- SEND (quick reply) -> chat, waiting
- PHOTO_CHOSEN -> chat, reading photo
- USE_FORM -> review
- RESET -> safety

## chat, typed

- TYPE -> chat
- SEND -> chat, waiting
- SEND (quick reply) -> chat, waiting
- PHOTO_CHOSEN -> chat, reading photo
- USE_FORM -> review
- RESET -> safety

## chat, waiting

- TYPE -> chat, waiting
- PREVIEW -> chat, waiting
- TURN_OK (question) -> chat
- TURN_OK (draft) -> review
- TURN_OK (draft, open ticket) -> review, choice
- TURN_OK (form) -> review
- TURN_OK (emergency) -> review, emergency
- TURN_FAILED (retryable) -> chat, retryable
- TURN_FAILED (superseded) -> chat, superseded
- TURN_FAILED (fatal) -> chat, fatal
- USE_FORM -> review
- RESET -> safety

## chat, with photo

- TYPE -> chat
- SEND (quick reply) -> chat, waiting
- PHOTO_CHOSEN -> chat, reading photo
- REMOVE_PHOTO -> chat
- USE_FORM -> review
- RESET -> safety

## chat, reading photo

- TYPE -> chat, reading photo
- SEND (quick reply) -> chat, waiting
- PHOTO_CHOSEN -> chat, reading photo
- PHOTO_READ -> chat
- PHOTO_READ (emergency) -> review, emergency
- PHOTO_FAILED -> chat
- USE_FORM -> review
- RESET -> safety

## chat, retryable

- TYPE -> chat, retryable
- RETRY -> chat, waiting
- USE_FORM -> review
- RESET -> safety

## chat, superseded

- TYPE -> chat, superseded
- RELOADED -> chat
- RELOADED (reported) -> chat, fatal
- RELOAD_FAILED -> chat, fatal
- USE_FORM -> review
- RESET -> safety

## chat, fatal

- TYPE -> chat, fatal
- USE_FORM -> review
- RESET -> safety

## review

- EDIT -> review
- BACK -> chat
- SUBMIT -> review, sending
- RESET -> safety

## review, choice

- EDIT -> review, choice
- CHOOSE -> review, choice
- BACK -> chat
- RESET -> safety

## review, with photo

- REMOVE_PHOTO -> review
- EDIT -> review
- BACK -> chat
- SUBMIT -> review, sending
- RESET -> safety

## review, sending

- REPORTED -> done
- POSSIBLE_DUPLICATE -> review, choice
- REPORT_FAILED -> review
- RESET -> safety

## review, failed

- EDIT -> review
- BACK -> chat
- SUBMIT -> review, sending
- RESET -> safety

## review, emergency

- EDIT -> review, emergency
- RESET -> safety

## done

- RESET -> safety
