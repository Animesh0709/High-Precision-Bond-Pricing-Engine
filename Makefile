.PHONY: run test serve build cli docker-serve

run:
	docker build -t yubi-bond-pricer . && docker run --rm yubi-bond-pricer

test:
	npm test

serve:
	npm run serve

build:
	npm run build

cli:
	npm run cli

docker-serve:
	docker build -t yubi-bond-pricer . && docker run --rm -p 3000:3000 yubi-bond-pricer node dist/server/app.js
